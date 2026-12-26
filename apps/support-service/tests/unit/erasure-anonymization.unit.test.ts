import assert from "node:assert/strict";
import {
  anonymizeCustomerTickets,
  normalizeErasureIdentifiers,
  type CustomerErasurePrisma,
} from "../../src/modules/tickets/customer-erasure.util.js";

interface CapturedCalls {
  findMany: any[];
  ticketUpdateMany: any[];
  messageUpdateMany: any[];
}

function createFakePrisma(options: {
  tickets?: { id: string }[];
  ticketCount?: number;
  messageCount?: number;
}): { prisma: any; calls: CapturedCalls } {
  const calls: CapturedCalls = {
    findMany: [],
    ticketUpdateMany: [],
    messageUpdateMany: [],
  };
  const prisma = {
    ticket: {
      findMany: async (args: any) => {
        calls.findMany.push(args);
        return options.tickets ?? [];
      },
      updateMany: async (args: any) => {
        calls.ticketUpdateMany.push(args);
        return { count: options.ticketCount ?? 0 };
      },
    },
    ticketMessage: {
      updateMany: async (args: any) => {
        calls.messageUpdateMany.push(args);
        return { count: options.messageCount ?? 0 };
      },
    },
  };
  return { prisma, calls };
}

function createService(prisma: any): {
  anonymizeCustomerData: (
    identifiers: string[],
  ) => Promise<{ ticketsAnonymized: number; messagesAnonymized: number }>;
} {
  const typed = prisma as CustomerErasurePrisma;
  return {
    anonymizeCustomerData: (identifiers) =>
      anonymizeCustomerTickets(typed, identifiers),
  };
}

async function runTests() {
  console.log("==================================================");
  console.log(" SUPPORT SERVICE - ERASURE ANONYMIZATION TESTS    ");
  console.log("==================================================\n");

  // 0. Identifier normalization trims, drops blanks, and dedupes
  {
    assert.deepEqual(
      normalizeErasureIdentifiers([
        "user_clerk_1",
        " user_clerk_1 ",
        "",
        "   ",
        "user_clerk_2",
      ]),
      ["user_clerk_1", "user_clerk_2"],
    );
    console.log("  ✓ normalizeErasureIdentifiers trims, drops blanks, dedupes");
  }

  // 1. Empty identifiers short-circuit without touching the database
  {
    const { prisma, calls } = createFakePrisma({});
    const service = createService(prisma);
    const result = await service.anonymizeCustomerData(["", "   "]);
    assert.deepEqual(result, { ticketsAnonymized: 0, messagesAnonymized: 0 });
    assert.equal(calls.findMany.length, 0);
    assert.equal(calls.ticketUpdateMany.length, 0);
    assert.equal(calls.messageUpdateMany.length, 0);
    console.log("  ✓ Empty identifiers short-circuit with zero DB queries");
  }

  // 2. Identifiers are trimmed and deduplicated before querying
  {
    const { prisma, calls } = createFakePrisma({
      tickets: [{ id: "tkt_1" }],
      ticketCount: 1,
      messageCount: 3,
    });
    const service = createService(prisma);
    const result = await service.anonymizeCustomerData([
      "user_clerk_1",
      " user_clerk_1 ",
      "user_clerk_2",
    ]);
    assert.deepEqual(calls.findMany[0].where, {
      customerId: { in: ["user_clerk_1", "user_clerk_2"] },
    });
    assert.deepEqual(result, { ticketsAnonymized: 1, messagesAnonymized: 3 });
    console.log("  ✓ Identifiers trimmed and deduplicated");
  }

  // 3. Tickets lose contact PII and metadata; messages redacted
  {
    const { prisma, calls } = createFakePrisma({
      tickets: [{ id: "tkt_1" }, { id: "tkt_2" }],
      ticketCount: 2,
      messageCount: 4,
    });
    const service = createService(prisma);
    const result = await service.anonymizeCustomerData(["user_clerk_1"]);

    assert.deepEqual(calls.ticketUpdateMany[0], {
      where: { customerId: { in: ["user_clerk_1"] } },
      data: {
        customerId: null,
        customerEmail: null,
        customerPhone: null,
        metadata: {},
      },
    });

    assert.deepEqual(calls.messageUpdateMany[0], {
      where: {
        ticketId: { in: ["tkt_1", "tkt_2"] },
        isInternalNote: false,
        OR: [
          { senderId: { in: ["user_clerk_1"] } },
          { senderRole: "CUSTOMER" },
        ],
      },
      data: {
        senderId: "deleted-user",
        senderName: "Deleted User",
        content: "[REDACTED: user data erased]",
        mediaAttachments: [],
      },
    });
    assert.deepEqual(result, { ticketsAnonymized: 2, messagesAnonymized: 4 });
    console.log(
      "  ✓ Ticket PII nulled and customer messages redacted (internal notes preserved)",
    );
  }

  // 4. No matching tickets means no message redaction sweep is issued
  {
    const { prisma, calls } = createFakePrisma({ tickets: [], ticketCount: 0 });
    const service = createService(prisma);
    const result = await service.anonymizeCustomerData(["user_clerk_missing"]);
    assert.equal(calls.messageUpdateMany.length, 0);
    assert.deepEqual(result, { ticketsAnonymized: 0, messagesAnonymized: 0 });
    console.log("  ✓ No matching tickets skips message redaction");
  }

  console.log("\n==================================================");
  console.log("🎉 ALL SUPPORT ERASURE ANONYMIZATION TESTS PASSED");
  console.log("==================================================");
}

runTests().catch((err) => {
  console.error("❌ Support erasure anonymization tests failed:", err);
  process.exit(1);
});
