export type Address = `0x${string}`;

export enum Dex {
  GAINS = 'gains',
  LIGHTER = 'lighter',
}

/** TP / SL leg attached to an executed position. */
export interface PerpsPositionTpSl {
  size: string;
  price: number;
  id: string;
}

/** Executed (open) perp position as returned by REST and WS. */
export interface PerpsPositionSchema {
  id: string;
  collateral: number;
  entryPriceQuote: number;
  currentLeverage: number;
  amountUSD: number;
  amountRaw: bigint;
  side: 'BUY' | 'SELL';
  liquidationPriceQuote: number;
  currentPriceQuote: number;
  realizedPnlUSD: number;
  unrealizedPnlUSD: number;
  realizedPnlPercent: number;
  unrealizedPnlPercent: number;
  tp: PerpsPositionTpSl[];
  sl: PerpsPositionTpSl[];
  marketId: string;
  exchange: Dex;
  feesOpeningUSD: number;
  feesClosingUSD: number;
  feesFundingUSD: number;
  openDate: Date | string;
  lastUpdate: Date | string;
  address: Address;
  chainId: string;
  collateralAsset: string;
}

/** Unfilled (pending) order — superset of a position with a `type` tag. */
export interface PerpsPositionNonExecutedSchema extends PerpsPositionSchema {
  type: 'STOP' | 'LIMIT';
}

/** Message received on the perp-positions stream. */
export interface MobulaPerpPositionsWsMessage {
  type: 'perp-positions-open' | 'perp-positions-unfilled';
  data: PerpsPositionSchema[] | PerpsPositionNonExecutedSchema[];
  subscriptionId: string;
}

/** Confirmation / termination frames. */
export interface MobulaPerpPositionsWsLifecycle {
  event: 'subscribed' | 'unsubscribed';
  subscriptionId: string;
}
