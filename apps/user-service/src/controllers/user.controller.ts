import { z } from "zod";
import type { FastifyReply, FastifyRequest } from "fastify";
import { publishSecurityAuditEvent } from "@repo/kafka";
import { userService } from "../services/user.service.js";
import { producer } from "../utils/kafka.js";
import { logger } from "../observability/metrics.js";
import {
  UpdateUserAccountSchema,
  AdminUpdateUserStatusSchema,
} from "@repo/types";
import type { UserStatus } from "@repo/user-db";

const GetMeQuerySchema = z.object({
  email: z.string().email().optional(),
  phone: z.string().max(30).optional(),
});

export class UserController {
  async getMe(request: FastifyRequest, reply: FastifyReply) {
    const authUserId = request.authUserId!;
    let user = await userService.getCurrentUser(authUserId);

    if (!user) {
      // Auto-provision if initial request carries valid email
      const query = GetMeQuerySchema.parse(request.query || {});
      if (query.email) {
        user = await userService.getOrCreateUser(
          authUserId,
          query.email,
          query.phone,
        );
      } else {
        return reply.status(404).send({
          message:
            "User account not found. Please sync via auth webhook or provide email.",
        });
      }
    }

    return reply.status(200).send(user);
  }

  async updateMe(request: FastifyRequest, reply: FastifyReply) {
    const authUserId = request.authUserId!;
    const body = UpdateUserAccountSchema.parse(request.body);

    const updated = await userService.updateAccount(authUserId, body);
    return reply.status(200).send(updated);
  }

  async deleteMe(request: FastifyRequest, reply: FastifyReply) {
    const authUserId = request.authUserId!;
    const result = await userService.requestAccountDeletion(authUserId);
    return reply.status(200).send(result);
  }

  async exportMyData(request: FastifyRequest, reply: FastifyReply) {
    const authUserId = request.authUserId!;
    const data = await userService.exportUserData(authUserId);
    if (!data) {
      return reply.status(404).send({ message: "User account not found" });
    }

    const safeFileId = authUserId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="larekmart-data-export-${safeFileId}.json"`,
      )
      .header("Cache-Control", "no-store")
      .status(200)
      .send(data);
  }

  async adminListUsers(request: FastifyRequest, reply: FastifyReply) {
    const query = request.query as {
      page?: string;
      limit?: string;
      status?: string;
      search?: string;
      isSeller?: string;
    };

    const rawPage = query.page ? Number.parseInt(query.page, 10) : 1;
    const rawLimit = query.limit ? Number.parseInt(query.limit, 10) : 20;
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Math.min(
      Math.max(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 20, 1),
      100,
    );

    const isSeller =
      query.isSeller === "true"
        ? true
        : query.isSeller === "false"
          ? false
          : undefined;

    const result = await userService.adminListUsers({
      page,
      limit,
      status: query.status as UserStatus | undefined,
      isSeller,
      search: query.search,
    });

    return reply.status(200).send(result);
  }

  async adminGetUser(request: FastifyRequest, reply: FastifyReply) {
    const params = request.params as { id: string };
    const user = await userService.adminGetUserById(params.id);

    if (!user) {
      return reply.status(404).send({ message: "User not found" });
    }

    return reply.status(200).send(user);
  }

  async adminUpdateStatus(request: FastifyRequest, reply: FastifyReply) {
    const params = request.params as { id: string };
    const body = AdminUpdateUserStatusSchema.parse(request.body);

    const updated = await userService.adminUpdateUserStatus(params.id, {
      status: body.status,
      isSeller: body.isSeller,
    });

    // Append-only security audit record for privileged account mutations (SOC 2).
    // Audit emission is best-effort and must never fail the admin operation.
    const requestId =
      typeof request.headers["x-request-id"] === "string"
        ? request.headers["x-request-id"]
        : request.id;
    void publishSecurityAuditEvent(producer, {
      eventType: "admin.user.status_updated",
      category: "ADMIN_ACTION",
      severity: "WARNING",
      outcome: "SUCCESS",
      service: "user-service",
      actorType: "ADMIN",
      actorId: request.authUserId,
      targetType: "user",
      targetId: updated.id,
      requestId,
      ipAddress: request.ip,
      metadata: {
        status: body.status,
        isSeller: body.isSeller ?? null,
      },
    }).catch((err: unknown) => {
      logger.error(
        `Failed to publish security audit event for admin user update: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });

    return reply.status(200).send(updated);
  }
}

export const userController = new UserController();
