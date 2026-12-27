export interface CustomerErasurePrisma {
  ticket: {
    findMany(args: {
      where: { customerId: { in: string[] } };
      select: { id: true };
    }): Promise<Array<{ id: string }>>;
    updateMany(args: {
      where: { customerId: { in: string[] } };
      data: {
        customerId: null;
        customerEmail: null;
        customerPhone: null;
        metadata: Record<string, never>;
      };
    }): Promise<{ count: number }>;
  };
  ticketMessage: {
    updateMany(args: {
      where: {
        ticketId: { in: string[] };
        isInternalNote: false;
        OR: Array<
          { senderId: { in: string[] } } | { senderRole: "CUSTOMER" }
        >;
      };
      data: {
        senderId: string;
        senderName: string;
        content: string;
        mediaAttachments: [];
      };
    }): Promise<{ count: number }>;
  };
}

export function normalizeErasureIdentifiers(identifiers: string[]): string[] {
  return [
    ...new Set(
      identifiers
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
}

/**
 * GDPR Art. 17 / 5(1)(e) cascade anonymization for a deleted user.
 * Clears contact PII from tickets and redacts customer-authored messages
 * while keeping the ticket shell, agent replies, and internal notes for audit.
 */
export async function anonymizeCustomerTickets(
  prisma: CustomerErasurePrisma,
  identifiers: string[],
): Promise<{ ticketsAnonymized: number; messagesAnonymized: number }> {
  const ids = normalizeErasureIdentifiers(identifiers);
  if (ids.length === 0) {
    return { ticketsAnonymized: 0, messagesAnonymized: 0 };
  }

  const tickets = await prisma.ticket.findMany({
    where: { customerId: { in: ids } },
    select: { id: true },
  });
  const ticketIds = tickets.map((ticket) => ticket.id);

  const ticketsResult = await prisma.ticket.updateMany({
    where: { customerId: { in: ids } },
    data: {
      customerId: null,
      customerEmail: null,
      customerPhone: null,
      metadata: {},
    },
  });

  let messagesAnonymized = 0;
  if (ticketIds.length > 0) {
    const messagesResult = await prisma.ticketMessage.updateMany({
      where: {
        ticketId: { in: ticketIds },
        isInternalNote: false,
        OR: [{ senderId: { in: ids } }, { senderRole: "CUSTOMER" }],
      },
      data: {
        senderId: "deleted-user",
        senderName: "Deleted User",
        content: "[REDACTED: user data erased]",
        mediaAttachments: [],
      },
    });
    messagesAnonymized = messagesResult.count;
  }

  return {
    ticketsAnonymized: ticketsResult.count,
    messagesAnonymized,
  };
}
