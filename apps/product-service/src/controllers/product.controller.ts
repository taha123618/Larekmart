import { Request, Response } from "express";
import { prisma, Prisma } from "@repo/product-db";
import { ProductFormSchema } from "@repo/types";
import { toProductEventPayload } from "../search/product-payload.js";
import { createLogger, measureAsync } from "@repo/monitoring";
import {
  getCachedProduct,
  getCachedProducts,
  setCachedProduct,
  setCachedProducts,
  invalidateCatalogCache,
  markProductBloomWarmed,
  mightProductIdExist,
  registerKnownProductId,
} from "../cache/catalog-cache.js";
import { emitProductViewed } from "../utils/kafka.js";

const logger = createLogger("product-service:controller");

export const createProduct = async (req: Request, res: Response) => {
  const parsed = ProductFormSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: "Validation failed",
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const { categorySlug, ...rest } = parsed.data;
  // SEC-02 Seller Attribution: Assign sellerId from authenticated identity unless admin explicitly delegates
  const sellerId =
    req.userRole === "admin"
      ? (req.body.sellerId as string | undefined) || req.userId
      : req.userId;

  const data: Prisma.ProductCreateInput = {
    ...rest,
    sellerId,
    category: {
      connect: { slug: categorySlug },
    },
  };

  const { result: product } = await measureAsync(
    "db.product.create",
    async () => {
      return await prisma.$transaction(async (tx) => {
        const created = await tx.product.create({ data });
        const eventPayload = toProductEventPayload(created);

        // Transactional Outbox: persist event atomically with entity write
        await tx.outboxEvent.create({
          data: {
            topic: "product.created",
            payload: eventPayload as unknown as Prisma.InputJsonValue,
          },
        });

        if (req.body.taxCategoryCode) {
          await tx.outboxEvent.create({
            data: {
              topic: "product.tax-category.updated",
              payload: {
                productId: String(created.id),
                taxCategoryCode: String(req.body.taxCategoryCode),
              },
            },
          });
        }

        return created;
      });
    },
  );

  logger.info(`Product created successfully with ID: ${product.id}`);

  registerKnownProductId(product.id);
  await invalidateCatalogCache();
  res.status(201).json(product);
};

export const updateProduct = async (req: Request, res: Response) => {
  const { id } = req.params;
  const productId = Number(id);
  if (!Number.isInteger(productId) || productId <= 0) {
    return res.status(400).json({ message: "Invalid product ID format" });
  }

  // SEC-02 Seller Attribution Verification:
  // Non-admin sellers can only modify their own products.
  const existingProduct = await prisma.product.findUnique({
    where: { id: productId },
  });

  if (!existingProduct) {
    return res.status(404).json({ message: "Product not found" });
  }

  const isAdmin = req.userRole === "admin";
  const isOwner =
    Boolean(req.userId) &&
    Boolean(existingProduct.sellerId) &&
    existingProduct.sellerId === req.userId;

  if (!isAdmin && !isOwner) {
    return res.status(403).json({
      message:
        "Access forbidden: you do not have permission to modify this product",
    });
  }

  const UpdateProductSchema = ProductFormSchema.partial();
  const rawBody = (
    req.body && typeof req.body === "object" ? req.body : {}
  ) as Record<string, unknown>;
  const taxCategoryCode =
    typeof rawBody.taxCategoryCode === "string" &&
    rawBody.taxCategoryCode.trim().length > 0
      ? rawBody.taxCategoryCode.trim()
      : undefined;

  const parsedUpdate = UpdateProductSchema.safeParse(rawBody);
  if (!parsedUpdate.success) {
    return res.status(400).json({
      message: "Validation failed",
      errors: parsedUpdate.error.flatten().fieldErrors,
    });
  }

  const { categorySlug, ...allowedFields } = parsedUpdate.data;
  const data: Prisma.ProductUpdateInput = {
    ...allowedFields,
    ...(categorySlug ? { category: { connect: { slug: categorySlug } } } : {}),
    ...(isAdmin && typeof rawBody.sellerId === "string"
      ? { sellerId: rawBody.sellerId }
      : {}),
  };

  const { result: updatedProduct } = await measureAsync(
    "db.product.update",
    async () => {
      return await prisma.$transaction(async (tx) => {
        const updated = await tx.product.update({
          where: { id: productId },
          data,
        });

        // Transactional Outbox: persist update event atomically
        await tx.outboxEvent.create({
          data: {
            topic: "product.updated",
            payload: updated as unknown as Prisma.InputJsonValue,
          },
        });

        if (taxCategoryCode) {
          await tx.outboxEvent.create({
            data: {
              topic: "product.tax-category.updated",
              payload: {
                productId: String(productId),
                taxCategoryCode,
              },
            },
          });
        }

        return updated;
      });
    },
  );

  logger.info(`Product updated successfully with ID: ${productId}`);
  registerKnownProductId(updatedProduct.id);
  await invalidateCatalogCache();
  return res.status(200).json(updatedProduct);
};

export const deleteProduct = async (req: Request, res: Response) => {
  const { id } = req.params;
  const productId = Number(id);
  if (!Number.isInteger(productId) || productId <= 0) {
    return res.status(400).json({ message: "Invalid product ID format" });
  }

  // SEC-02 Seller Attribution Verification:
  // Non-admin sellers can only delete their own products.
  const existingProduct = await prisma.product.findUnique({
    where: { id: productId },
  });

  if (!existingProduct) {
    return res.status(404).json({ message: "Product not found" });
  }

  const isAdmin = req.userRole === "admin";
  const isOwner =
    Boolean(req.userId) &&
    Boolean(existingProduct.sellerId) &&
    existingProduct.sellerId === req.userId;

  if (!isAdmin && !isOwner) {
    return res.status(403).json({
      message:
        "Access forbidden: you do not have permission to delete this product",
    });
  }

  const { result: deletedProduct } = await measureAsync(
    "db.product.delete",
    async () => {
      return await prisma.$transaction(async (tx) => {
        const deleted = await tx.product.delete({
          where: { id: productId },
        });

        // Transactional Outbox: persist deletion event atomically
        await tx.outboxEvent.create({
          data: {
            topic: "product.deleted",
            payload: productId,
          },
        });

        return deleted;
      });
    },
  );

  logger.info(`Product deleted with ID: ${productId}`);
  await invalidateCatalogCache();

  return res.status(200).json(deletedProduct);
};

export const getProducts = async (req: Request, res: Response) => {
  const { sort, category, search, limit, sellerId, ids } = req.query;

  // Batch lookup by comma-separated product IDs (eliminates storefront N+1 fetches)
  if (typeof ids === "string" && ids.trim().length > 0) {
    const parsedIds = Array.from(
      new Set(
        ids
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ).slice(0, 100);

    if (parsedIds.length === 0) {
      return res.status(200).json([]);
    }

    const { result: batchProducts } = await measureAsync(
      "db.product.findManyByIds",
      async () =>
        prisma.product.findMany({
          where: { id: { in: parsedIds } },
          take: 100,
        }),
    );
    for (const p of batchProducts) registerKnownProductId(p.id);
    return res.status(200).json(batchProducts);
  }

  const query = {
    sort: typeof sort === "string" ? sort : undefined,
    category: typeof category === "string" ? category : undefined,
    search: typeof search === "string" ? search : undefined,
    limit: typeof limit === "string" ? limit : undefined,
    sellerId: typeof sellerId === "string" ? sellerId : undefined,
  };

  const cached = await getCachedProducts(query);
  if (cached) {
    for (const p of cached) registerKnownProductId(p.id);
    return res.status(200).json(cached);
  }

  const orderBy = (() => {
    switch (sort) {
      case "asc":
        return { price: Prisma.SortOrder.asc };
      case "desc":
        return { price: Prisma.SortOrder.desc };
      case "oldest":
        return { createdAt: Prisma.SortOrder.asc };
      default:
        return { createdAt: Prisma.SortOrder.desc };
    }
  })();

  const DEFAULT_PRODUCTS_LIMIT = 20;
  const MAX_PRODUCTS_LIMIT = 100;
  const parsedLimit =
    limit !== undefined ? Number(limit) : DEFAULT_PRODUCTS_LIMIT;
  const safeTake =
    Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(Math.floor(parsedLimit), MAX_PRODUCTS_LIMIT)
      : DEFAULT_PRODUCTS_LIMIT;

  const { result: products } = await measureAsync(
    "db.product.findMany",
    async () => {
      return await prisma.product.findMany({
        where: {
          category: category ? { slug: category as string } : undefined,
          name: search
            ? { contains: search as string, mode: "insensitive" }
            : undefined,
          sellerId: sellerId ? (sellerId as string) : undefined,
        },
        orderBy,
        take: safeTake,
      });
    },
  );

  for (const p of products) registerKnownProductId(p.id);
  // NOTE: Never call markProductBloomWarmed(true) from a paginated top-20 listing,
  // or GET /products/:id would falsely return null for existing products #21+.
  await setCachedProducts(query, products);
  res.status(200).json(products);
};

function emitViewForProduct(
  req: Request,
  product: { id: number; categorySlug?: string | null },
): void {
  const headerString = (name: string): string | undefined => {
    const val = req.headers?.[name];
    return typeof val === "string" && val.trim().length > 0
      ? val.trim()
      : undefined;
  };
  const userId = req.userId ?? headerString("x-user-id") ?? null;
  const visitorId = headerString("x-visitor-id");
  const sessionId = headerString("x-session-id") ?? null;

  emitProductViewed({
    productId: product.id,
    userId,
    visitorId,
    sessionId,
    categorySlug: product.categorySlug ?? undefined,
  });
}

export const getProduct = async (req: Request, res: Response) => {
  const { id } = req.params;
  const productId = Number(id);
  if (!Number.isInteger(productId) || productId <= 0) {
    return res.status(400).json({ message: "Invalid product ID format" });
  }

  if (!mightProductIdExist(productId)) {
    return res.status(200).json(null);
  }

  const cached = await getCachedProduct(productId);
  if (cached) {
    registerKnownProductId(productId);
    emitViewForProduct(req, cached);
    return res.status(200).json(cached);
  }

  const { result: product } = await measureAsync(
    "db.product.findUnique",
    async () => {
      return await prisma.product.findUnique({
        where: { id: productId },
      });
    },
  );

  // A null here means "no such product", not "not cached yet", so caching it
  // would only delay a subsequent real result.
  if (product) {
    registerKnownProductId(product.id);
    await setCachedProduct(productId, product);
    emitViewForProduct(req, product);
  }

  return res.status(200).json(product);
};
