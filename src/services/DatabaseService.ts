import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from '../models/database.js';
import { PerpPositionService } from './PerpPositionService.js';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly db: Kysely<Database>;

  constructor(
    private readonly config: ConfigService,
    private readonly perpPositionService: PerpPositionService,
  ) {
    this.db = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({
          connectionString: this.config.getOrThrow<string>('DB_URL'),
        }),
      }),
    });
  }

  async onModuleDestroy() {
    await this.db.destroy();
  }

  async getUserById(id: string) {
    return this.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
  }

  async getDuelById(id: string) {
    return this.db
      .selectFrom('duels')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
  }

  async getActiveDuelByWallet(wallet: string) {
    return this.db
      .selectFrom('duels')
      .innerJoin('users as creator', 'creator.id', 'duels.creator_id')
      .leftJoin('users as opponent', 'opponent.id', 'duels.opponent_id')
      .selectAll('duels')
      .where('duels.ready_both_at', 'is not', null)
      .where((eb) =>
        eb.or([
          eb('creator.wallet_address', '=', wallet),
          eb('opponent.wallet_address', '=', wallet),
        ]),
      )
      .orderBy('duels.ready_both_at', 'desc')
      .executeTakeFirst();
  }

  async buildDuelPayload(duelId: string, remainingSeconds: number) {
    const t0 = Date.now();

    const duel = await this.getDuelById(duelId);
    const tDuel = Date.now();
    if (!duel) {
      this.logger.log(
        `buildDuelPayload duel=${duelId} not found (getDuelById=${tDuel - t0}ms)`,
      );
      return null;
    }

    const [creator, opponent] = await Promise.all([
      this.getUserById(duel.creator_id),
      duel.opponent_id
        ? this.getUserById(duel.opponent_id)
        : Promise.resolve(null),
    ]);
    const tUsers = Date.now();

    const entries = [creator, opponent].filter(
      (u): u is NonNullable<typeof u> => !!u?.wallet_address,
    );

    const users = await Promise.all(
      entries.map(async (user) => {
        const tUserStart = Date.now();
        const positions = await this.perpPositionService.getOpenPositions({
          user: user.wallet_address!,
        });
        this.logger.log(
          `buildDuelPayload duel=${duelId} wallet=${user.wallet_address} getOpenPositions=${Date.now() - tUserStart}ms positions=${positions.length}`,
        );
        return { wallet: user.wallet_address!, positions };
      }),
    );
    const tPositions = Date.now();

    this.logger.log(
      `buildDuelPayload duel=${duelId} total=${tPositions - t0}ms (getDuelById=${tDuel - t0}ms, getUsers=${tUsers - tDuel}ms, positions=${tPositions - tUsers}ms, users=${users.length})`,
    );

    return { duelId: duel.id, remainingSeconds, users };
  }
}
