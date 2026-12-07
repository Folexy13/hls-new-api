import { logError } from './safe-logger.utility';
import { PrismaClient } from "@prisma/client";



class Database extends PrismaClient {
  constructor() {
    super();
    async () => {
      try {
        await this.$connect();

      } catch (err) {
        logError("Failed to connect to database", err);
        process.exit(1);
      }
    };
  }
}

export const db = new Database();