import { Controller, Get, Logger, Param, Query } from '@nestjs/common';
import { PerpPositionService } from '../services/PerpPositionService';

@Controller('perp-positions')
export class PerpPositionsController {
  private readonly logger = new Logger(PerpPositionsController.name);

  constructor(private readonly perpPositionService: PerpPositionService) {}

  @Get('open/:wallet')
  async getOpen(
    @Param('wallet') wallet: string,
    @Query('useCache') useCache?: string,
  ) {
    const t0 = Date.now();
    const cache = useCache !== 'false';
    this.logger.log(
      `GET /perp-positions/open/${wallet}?useCache=${cache}`,
    );

    const positions = await this.perpPositionService.getOpenPositions({
      user: wallet,
      useCache: cache,
    });

    this.logger.log(
      `GET /perp-positions/open/${wallet} -> ${positions.length} positions (${Date.now() - t0}ms)`,
    );
    return positions;
  }
}
