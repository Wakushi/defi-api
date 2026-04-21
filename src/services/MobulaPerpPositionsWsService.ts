import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAddress } from 'ethers';
import { clearInterval } from 'node:timers';
import WebSocket from 'ws';
import type {
  MobulaPerpPositionsWsMessage,
  PerpsPositionNonExecutedSchema,
  PerpsPositionSchema,
} from '../models/PerpsPosition';

type SubscriptionKey = `${string}-${'open' | 'unfilled'}`;

@Injectable()
export class MobulaPerpPositionsWsService implements OnModuleDestroy {
  private readonly logger = new Logger(MobulaPerpPositionsWsService.name);

  private readonly wsUrl: string;
  private readonly apiKey: string;

  private ws: WebSocket | null = null;
  private isConnecting = false;
  private isShuttingDown = false;

  private reconnectAttempts = 0;
  private isProcessing = false;
  private processingInterval: NodeJS.Timeout | null = null;

  private readonly PROCESSING_INTERVAL_MS = 200;
  private readonly SUBSCRIPTION_CONFIRM_TIMEOUT_MS = 10_000;

  private pendingSubscriptionsRequests = new Set<SubscriptionKey>();
  private pendingSubscriptionsAwaitingConfirm = new Map<
    SubscriptionKey,
    { sentAt: number }
  >();
  private subscriptions = new Map<
    SubscriptionKey,
    { registeredAt: number; lastMessageAt: number }
  >();

  private openPositions = new Map<string, PerpsPositionSchema[]>();
  private unfilledPositions = new Map<string, PerpsPositionNonExecutedSchema[]>();

  constructor(private readonly config: ConfigService) {
    this.wsUrl = this.config.getOrThrow<string>('MOBULA_POSITIONS_WS_URL');
    this.apiKey = this.config.getOrThrow<string>('MOBULA_API_KEY');
    this.startWorker();
  }

  async onModuleDestroy() {
    await this.shutdown();
  }

  // ── public API ──────────────────────────────────────────────────────────

  public requestSubscriptionIfNotSubscribed({
    wallet,
    type,
  }: {
    wallet: string;
    type: 'open' | 'unfilled';
  }): void {
    this.pendingSubscriptionsRequests.add(
      `${wallet}-${type}` as SubscriptionKey,
    );
  }

  public getWsCachedOpenPositions(
    wallet: string,
  ): PerpsPositionSchema[] | undefined {
    return this.openPositions.get(wallet.toLowerCase());
  }

  public getWsCachedUnfilledPositions(
    wallet: string,
  ): PerpsPositionNonExecutedSchema[] | undefined {
    return this.unfilledPositions.get(wallet.toLowerCase());
  }

  public async shutdown(): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    if (this.processingInterval) {
      clearInterval(this.processingInterval);
      this.processingInterval = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.subscriptions.clear();
    this.pendingSubscriptionsAwaitingConfirm.clear();
    this.pendingSubscriptionsRequests.clear();
  }

  // ── connection ──────────────────────────────────────────────────────────

  private connect(): void {
    if (this.isShuttingDown || this.isConnecting) return;
    this.isConnecting = true;

    this.ws = new WebSocket(this.wsUrl, { followRedirects: true });
    this.ws.onopen = () => this.handleOpen();
    this.ws.onmessage = (e) => this.handleMessage(e);
    this.ws.onerror = (e) => this.handleError(e);
    this.ws.onclose = (e) => this.handleClose(e);
  }

  private handleOpen(): void {
    this.isConnecting = false;
    this.reconnectAttempts = 0;
    this.processQueue();
  }

  private handleMessage(wsEvent: WebSocket.MessageEvent): void {
    try {
      const raw =
        typeof wsEvent.data === 'string'
          ? wsEvent.data
          : wsEvent.data.toString();
      const msg = JSON.parse(raw) as MobulaPerpPositionsWsMessage & {
        event?: 'subscribed' | 'unsubscribed';
      };
      const subscriptionKey = msg.subscriptionId as
        | SubscriptionKey
        | undefined;
      if (!subscriptionKey) return;

      if (
        'event' in msg &&
        (msg.event === 'subscribed' || msg.event === 'unsubscribed')
      ) {
        this.pendingSubscriptionsAwaitingConfirm.delete(subscriptionKey);
        if (msg.event === 'subscribed') {
          this.subscriptions.set(subscriptionKey, {
            registeredAt: Date.now(),
            lastMessageAt: Date.now(),
          });
        } else {
          this.subscriptions.delete(subscriptionKey);
        }
        return;
      }

      const sub = this.subscriptions.get(subscriptionKey);
      if (sub) {
        this.subscriptions.set(subscriptionKey, {
          ...sub,
          lastMessageAt: Date.now(),
        });
      }

      const wallet = subscriptionKey.split('-')[0];
      if (!wallet || !isAddress(wallet)) return;

      switch (msg.type) {
        case 'perp-positions-open':
          this.openPositions.set(
            wallet.toLowerCase(),
            msg.data as PerpsPositionSchema[],
          );
          break;
        case 'perp-positions-unfilled':
          this.unfilledPositions.set(
            wallet.toLowerCase(),
            msg.data as PerpsPositionNonExecutedSchema[],
          );
          break;
      }
    } catch (err) {
      this.logger.error(`WS message parse error: ${err}`);
    }
  }

  private handleError(error: unknown): void {
    this.logger.error(`Perp positions ws error: ${String(error)}`);
    this.reconnect();
  }

  private handleClose(_event: WebSocket.CloseEvent): void {
    this.isConnecting = false;
    if (this.isShuttingDown) return;

    const toResubscribe = new Set<SubscriptionKey>([
      ...this.subscriptions.keys(),
      ...this.pendingSubscriptionsAwaitingConfirm.keys(),
    ]);
    this.subscriptions.clear();
    this.pendingSubscriptionsAwaitingConfirm.clear();
    toResubscribe.forEach((k) => this.pendingSubscriptionsRequests.add(k));
  }

  private reconnect(): void {
    if (this.isShuttingDown) return;
    this.reconnectAttempts++;
    this.connect();
  }

  // ── worker ──────────────────────────────────────────────────────────────

  private startWorker(): void {
    if (this.processingInterval) return;
    this.processingInterval = setInterval(() => {
      if (this.isShuttingDown) return;

      this.requeueTimedOutPendingSubscriptions();
      if (this.pendingSubscriptionsRequests.size === 0) return;

      if (this.ws?.readyState === WebSocket.OPEN) {
        this.processQueue();
      } else if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
        this.connect();
      }
    }, this.PROCESSING_INTERVAL_MS);
  }

  private processQueue(): void {
    if (this.isProcessing || this.ws?.readyState !== WebSocket.OPEN) return;
    this.isProcessing = true;

    const pending = Array.from(this.pendingSubscriptionsRequests);
    this.pendingSubscriptionsRequests.clear();
    for (const key of pending) this.subscribe(key);

    this.isProcessing = false;
  }

  private subscribe(subscriptionKey: SubscriptionKey): void {
    if (this.subscriptions.has(subscriptionKey)) return;
    if (this.pendingSubscriptionsAwaitingConfirm.has(subscriptionKey)) return;

    const [wallet, type] = subscriptionKey.split('-') as [
      string,
      'open' | 'unfilled',
    ];
    if (!isAddress(wallet)) return;
    if (type !== 'open' && type !== 'unfilled') return;

    this.pendingSubscriptionsAwaitingConfirm.set(subscriptionKey, {
      sentAt: Date.now(),
    });

    const payload = {
      event: `perp-positions-${type}`,
      data: { wallet, subscriptionTracking: true, subscriptionId: subscriptionKey },
      authorization: this.apiKey,
    };

    try {
      this.ws!.send(JSON.stringify(payload));
    } catch (err) {
      this.logger.error(`subscribe send failed: ${err}`);
      this.pendingSubscriptionsAwaitingConfirm.delete(subscriptionKey);
      this.pendingSubscriptionsRequests.add(subscriptionKey);
    }
  }

  private requeueTimedOutPendingSubscriptions(): void {
    const now = Date.now();
    for (const [
      key,
      { sentAt },
    ] of this.pendingSubscriptionsAwaitingConfirm) {
      if (now - sentAt >= this.SUBSCRIPTION_CONFIRM_TIMEOUT_MS) {
        this.pendingSubscriptionsAwaitingConfirm.delete(key);
        this.pendingSubscriptionsRequests.add(key);
      }
    }
  }
}
