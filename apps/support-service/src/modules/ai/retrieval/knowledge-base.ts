import type { AiSupportResponse } from "@repo/types";

export interface KnowledgeItem {
  id: string;
  keywords: string[];
  intent: AiSupportResponse["intent"];
  answer: string;
  sources: string[];
  action?: AiSupportResponse["suggestedAction"];
}

/**
 * Curated support knowledge base. Kept deterministic and versioned alongside
 * the retrieval service so answers can be audited and evaluated offline.
 */
export const KNOWLEDGE_BASE: KnowledgeItem[] = [
  {
    id: "kb-order-tracking",
    keywords: [
      "track",
      "tracking",
      "status",
      "where is",
      "package",
      "delivery status",
    ],
    intent: "ORDER_TRACKING",
    answer:
      "You can track your order in real-time by visiting the Track Order page (/track) or heading to your Account Orders section. You will need your Order ID and email address.",
    sources: ["Larekmart Order Lifecycle Guide", "Courier Tracking API"],
    action: "TRACK_ORDER",
  },
  {
    id: "kb-shipping-inquiry",
    keywords: [
      "shipping",
      "delivery time",
      "carrier",
      "tcs",
      "leopards",
      "dhl",
      "how long",
    ],
    intent: "SHIPPING_INQUIRY",
    answer:
      "Standard domestic delivery takes 2–4 business days via our verified logistics partners (TCS, Leopards, DHL Express). Expedited delivery options are available at checkout depending on your destination city.",
    sources: ["Larekmart Shipping Policy v2"],
    action: "TRACK_ORDER",
  },
  {
    id: "kb-return-policy",
    keywords: [
      "return",
      "refund",
      "exchange",
      "damaged",
      "wrong item",
      "send back",
      "rma",
    ],
    intent: "RETURN_POLICY",
    answer:
      "We offer a 14-day hassle-free return window for all eligible items. Items must be in unwashed, original condition with security tags intact. To start a return, visit your Order Details page and click 'Request Return' to generate an instant RMA slip.",
    sources: ["Larekmart Customer Protection & Return Terms"],
    action: "REQUEST_RETURN",
  },
  {
    id: "kb-payment-methods",
    keywords: [
      "payment",
      "credit card",
      "stripe",
      "cash on delivery",
      "cod",
      "debit",
      "pay",
    ],
    intent: "PAYMENT_METHODS",
    answer:
      "Larekmart supports secure checkout via Stripe (Visa, Mastercard, American Express) with 3D Secure verification, as well as Cash on Delivery (COD) for supported domestic locations.",
    sources: ["Larekmart PCI-DSS Compliance & Billing Documentation"],
    action: "VIEW_CART",
  },
  {
    id: "kb-seller-onboarding",
    keywords: [
      "seller",
      "merchant",
      "vendor",
      "sell",
      "onboarding",
      "kyb",
      "storefront",
    ],
    intent: "SELLER_ONBOARDING",
    answer:
      "Interested in selling on Larekmart? You can apply through our Merchant Onboarding portal (/become-a-seller). Complete the 4-step KYB registration with your business verification documents to begin listing products.",
    sources: ["Merchant Onboarding & KYB Standards"],
  },
];
