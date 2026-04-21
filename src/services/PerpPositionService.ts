import { Injectable, Logger } from '@nestjs/common';
import type { PerpsPositionSchema } from '../models/PerpsPosition';
import { MobulaPerpPositionsWsService } from './MobulaPerpPositionsWsService';
import { PerpPositionsRestService } from './PerpPositionsRestService';

@Injectable()
export class PerpPositionService {
  private readonly logger = new Logger(PerpPositionService.name);

  /**
   * Closed-position registry keyed by `${id}-${openDate.getTime()}`.
   * Used to immediately hide positions after a local close, before the WS /
   * REST snapshot catches up.
   */
  private closedPositions = new Set<string>();

  constructor(
    private readonly ws: MobulaPerpPositionsWsService,
    private readonly rest: PerpPositionsRestService,
  ) {}

  async getOpenPositions(args: {
    user: string;
    useCache?: boolean;
  }): Promise<PerpsPositionSchema[]> {
    const { user, useCache = true } = args;

    this.ws.requestSubscriptionIfNotSubscribed({ wallet: user, type: 'open' });

    const cached = this.ws.getWsCachedOpenPositions(user);
    const hasCache = !!cached?.length;

    if (!hasCache || !useCache) {
      const reason = !useCache
        ? 'useCache=false'
        : cached === undefined
          ? 'cache cold'
          : 'cache empty';
      this.logger.log(
        `getOpenPositions wallet=${user} → REST fallback (${reason})`,
      );
      const rest = await this.rest.fetchExecutedPositions(user);
      const filtered = this.filter(rest);
      this.logger.log(
        `getOpenPositions wallet=${user} REST returned ${rest.length} positions (${filtered.length} after filter)`,
      );
      return filtered;
    }

    const filtered = this.filter(cached!);
    this.logger.log(
      `getOpenPositions wallet=${user} → WS cache hit (${cached!.length} positions, ${filtered.length} after filter)`,
    );
    return filtered;
  }

  registerClosedPosition(positionId: string, openDate: Date | string): void {
    this.closedPositions.add(
      `${positionId}-${new Date(openDate).getTime()}`,
    );
  }

  private filter(positions: PerpsPositionSchema[]): PerpsPositionSchema[] {
    if (!positions?.length) return [];
    return positions.filter((p) => {
      const key = `${p.id}-${new Date(p.openDate).getTime()}`;
      return !this.closedPositions.has(key);
    });
  }
}
