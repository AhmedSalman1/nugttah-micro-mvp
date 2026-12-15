import type { SupportedCurrency } from "../money/minor-units.js";
import type { BilingualName } from "../tenant/merchant.model.js";

export interface AuthenticatedMerchant {
  merchantId: string;
  name: BilingualName;
  currency: SupportedCurrency;
  cashbackRateBps: number;
}

export type PartnerRole = "merchant_partner" | "ops_operator";

export interface AuthenticatedPartner {
  role: PartnerRole;
  merchantId?: string;
  currency?: SupportedCurrency;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      merchant?: AuthenticatedMerchant;
      partner?: AuthenticatedPartner;
    }
  }
}
