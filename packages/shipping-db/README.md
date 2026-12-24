# @repo/shipping-db

PostgreSQL Prisma client and migrations for Larekmart's `shipping-service`.

## Usage

```ts
import { prisma, ShipmentStatus } from "@repo/shipping-db";

const shipment = await prisma.shipment.findUnique({
  where: { id },
  include: { items: true, packages: true, trackingEvents: true },
});
```

Connection pool sizing uses `PRISMA_CONNECTION_LIMIT` (default `10`) and `PRISMA_POOL_TIMEOUT` (default `15`) from `.env.example`, sized against the PgBouncer connection budget ([docs/DATA-PLANE-SCALING.md](../../docs/DATA-PLANE-SCALING.md)).
