"use client";

import { useState } from "react";
import { useAuth } from "@clerk/nextjs";
import type { ShippingFormInputs } from "@repo/types";
import {
  createProviderPaymentIntent,
  type ClientPaymentProvider,
  type PaymentIntentResponse,
} from "@/services/payment.service";
import StripePaymentForm from "@/components/StripePaymentForm";
import {
  CreditCard,
  Smartphone,
  Banknote,
  ExternalLink,
  Loader2,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

interface ProviderPaymentPanelProps {
  shippingForm: ShippingFormInputs;
  grandTotal: number;
  currency: string;
  taxCalculationId?: string;
  taxAmount?: number;
  onSwitchToCod: () => void;
}

export default function ProviderPaymentPanel({
  shippingForm,
  grandTotal,
  currency,
  taxCalculationId,
  taxAmount,
  onSwitchToCod,
}: ProviderPaymentPanelProps) {
  const { getToken } = useAuth();
  const [selectedProvider, setSelectedProvider] =
    useState<ClientPaymentProvider>("STRIPE");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intent, setIntent] = useState<PaymentIntentResponse | null>(null);

  const handleInitializeWallet = async (provider: "JAZZCASH" | "EASYPAISA") => {
    setLoading(true);
    setError(null);
    setIntent(null);
    try {
      const token = (await getToken()) ?? undefined;
      const orderId = `ord_${Date.now()}`;
      const result = await createProviderPaymentIntent(
        {
          provider,
          orderId,
          amount: Math.max(1, Number(grandTotal.toFixed(2))),
          currency: currency || "PKR",
          metadata: {
            city: shippingForm.city,
            country: shippingForm.country ?? "PK",
          },
        },
        token,
      );
      setIntent(result);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to initialize payment provider",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <button
          type="button"
          onClick={() => {
            setSelectedProvider("STRIPE");
            setIntent(null);
            setError(null);
          }}
          className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold transition ${
            selectedProvider === "STRIPE"
              ? "border-indigo-600 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
              : "border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          }`}
        >
          <CreditCard className="w-3.5 h-3.5" />
          Card / Stripe
        </button>

        <button
          type="button"
          onClick={() => {
            setSelectedProvider("JAZZCASH");
            setIntent(null);
            setError(null);
          }}
          className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold transition ${
            selectedProvider === "JAZZCASH"
              ? "border-rose-600 bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
              : "border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          }`}
        >
          <Smartphone className="w-3.5 h-3.5" />
          JazzCash
        </button>

        <button
          type="button"
          onClick={() => {
            setSelectedProvider("EASYPAISA");
            setIntent(null);
            setError(null);
          }}
          className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold transition ${
            selectedProvider === "EASYPAISA"
              ? "border-emerald-600 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              : "border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          }`}
        >
          <Smartphone className="w-3.5 h-3.5" />
          EasyPaisa
        </button>

        <button
          type="button"
          onClick={onSwitchToCod}
          className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2.5 text-xs font-bold hover:bg-slate-50 dark:hover:bg-slate-800 transition"
        >
          <Banknote className="w-3.5 h-3.5" />
          COD
        </button>
      </div>

      {selectedProvider === "STRIPE" ? (
        <StripePaymentForm
          shippingForm={shippingForm}
          taxCalculationId={taxCalculationId}
          taxAmount={taxAmount}
          onSwitchToCod={onSwitchToCod}
        />
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {selectedProvider === "JAZZCASH" ? "JazzCash" : "EasyPaisa"}{" "}
                Mobile Wallet
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Initialize a secure payment intent via payment-service (
                {currency || "PKR"} {grandTotal.toFixed(2)}).
              </p>
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {intent && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/40 p-4 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4" />
                <span>Payment Intent Initialized ({intent.status})</span>
              </div>
              <p className="font-mono text-slate-700 dark:text-slate-300">
                Reference: {intent.providerReference}
              </p>
              {intent.redirectUrl && (
                <a
                  href={intent.redirectUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Continue to {selectedProvider} Checkout
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={() =>
              void handleInitializeWallet(
                selectedProvider === "JAZZCASH" ? "JAZZCASH" : "EASYPAISA",
              )
            }
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-indigo-600 px-4 py-3 text-xs font-bold text-white hover:bg-slate-800 dark:hover:bg-indigo-500 disabled:opacity-60 transition"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            Pay with{" "}
            {selectedProvider === "JAZZCASH" ? "JazzCash" : "EasyPaisa"}
          </button>
        </div>
      )}
    </div>
  );
}
