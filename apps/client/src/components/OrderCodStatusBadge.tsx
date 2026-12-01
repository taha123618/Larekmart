"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import {
  fetchClientCodOrderStatus,
  type CodCollectionStatus,
} from "@/services/payment.service";
import { Banknote } from "lucide-react";

export default function OrderCodStatusBadge({ orderId }: { orderId: string }) {
  const { getToken } = useAuth();
  const [cod, setCod] = useState<CodCollectionStatus | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = (await getToken()) ?? undefined;
        const record = await fetchClientCodOrderStatus(orderId, token);
        if (active) setCod(record);
      } catch {
        // Non-blocking: order card still displays base COD indicator
      }
    })();
    return () => {
      active = false;
    };
  }, [orderId, getToken]);

  if (!cod) return null;

  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
      <Banknote className="w-3 h-3" />
      COD: {cod.status.replaceAll("_", " ")} ({cod.currency}{" "}
      {cod.collectedAmount}/{cod.expectedAmount})
    </span>
  );
}
