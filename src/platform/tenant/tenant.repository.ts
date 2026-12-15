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

  async findActiveBranchById(
    merchantId: Types.ObjectId | string,
    branchId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<BranchDocument | null> {
    return BranchModel.findOne({
      _id: branchId,
      merchantId,
      isActive: true,
    })
      .session(session ?? null)
      .exec();
  },

  async findActiveMerchantIds(session?: ClientSession): Promise<Types.ObjectId[]> {
    const docs = await MerchantModel.find({ isActive: true })
      .select({ _id: 1 })
      .lean<{ _id: Types.ObjectId }[]>()
      .session(session ?? null)
      .exec();

    return docs.map((doc) => doc._id);
  },
};
