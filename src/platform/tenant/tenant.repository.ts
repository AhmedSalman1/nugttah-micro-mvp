import type { ClientSession, Types } from "mongoose";
import { BranchModel, type BranchDocument } from "./branch.model.js";
import { MerchantModel, type MerchantDocument } from "./merchant.model.js";

export const tenantRepository = {
  async findActiveMerchantByPosTokenHash(
    tokenHash: string,
    now: Date = new Date(),
    session?: ClientSession,
  ): Promise<MerchantDocument | null> {
    const activeMatch = await MerchantModel.findOne({
      posTokenHash: tokenHash,
      isActive: true,
    })
      .session(session ?? null)
      .exec();

    if (activeMatch) {
      return activeMatch;
    }

    return MerchantModel.findOne({
      previousPosTokenHash: tokenHash,
      previousPosTokenExpiresAt: { $gt: now },
      isActive: true,
    })
      .session(session ?? null)
      .exec();
  },

  async findActiveMerchantByPartnerApiKeyHash(
    apiKeyHash: string,
    session?: ClientSession,
  ): Promise<MerchantDocument | null> {
    return MerchantModel.findOne({
      partnerApiKeyHash: apiKeyHash,
      isActive: true,
    })
      .session(session ?? null)
      .exec();
  },

  async findActiveBranchByExternalId(
    merchantId: Types.ObjectId | string,
    externalBranchId: string,
    session?: ClientSession,
  ): Promise<BranchDocument | null> {
    return BranchModel.findOne({
      merchantId,
      externalBranchId,
      isActive: true,
    })
      .session(session ?? null)
      .exec();
  },
};
