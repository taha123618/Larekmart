import type { CodCollectionRecord } from "@repo/types";
import { useApi } from "./useApi";

export type SellerCodStatus = CodCollectionRecord;

export function usePayments() {
  const api = useApi();

  const getCodOrderStatus = async (
    orderId: string,
  ): Promise<SellerCodStatus | null> => {
    try {
      const res = await api.get<{ record?: SellerCodStatus }>(
        `/api/v1/payments/cod/${encodeURIComponent(orderId)}`,
      );
      return res?.record ?? null;
    } catch {
      return null;
    }
  };

  return {
    getCodOrderStatus,
  };
}
