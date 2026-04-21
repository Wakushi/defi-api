import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { getAddress } from 'ethers';
import type {
  PerpsPositionNonExecutedSchema,
  PerpsPositionSchema,
} from '../models/PerpsPosition';

@Injectable()
export class PerpPositionsRestService {
  private readonly logger = new Logger(PerpPositionsRestService.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(private readonly config: ConfigService) {
    this.baseUrl =
      this.config.get<string>('MOBULA_URL') ?? 'https://api.mobula.io';
    this.apiKey = this.config.getOrThrow<string>('MOBULA_API_KEY');
  }

  async fetchExecutedPositions(user: string): Promise<PerpsPositionSchema[]> {
    return this.get<PerpsPositionSchema[]>(
      '/api/2/wallet/positions/perp/open',
      getAddress(user),
    );
  }

  async fetchUnexecutedOrders(
    user: string,
  ): Promise<PerpsPositionNonExecutedSchema[]> {
    return this.get<PerpsPositionNonExecutedSchema[]>(
      '/api/2/wallet/positions/perp/unfilled',
      getAddress(user),
    );
  }

  private async get<T>(endpoint: string, wallet: string): Promise<T> {
    try {
      const res = await axios.get<{ data: T }>(`${this.baseUrl}${endpoint}`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        params: { wallet },
      });
      return res.data.data;
    } catch (err) {
      const msg = axios.isAxiosError(err) ? err.message : String(err);
      this.logger.error(`GET ${endpoint} wallet=${wallet} failed: ${msg}`);
      return [] as T;
    }
  }
}
