import { Types } from "mongoose";
import { VoucherModel, type VoucherDocument } from "./voucher.model.js";

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

export interface VoucherRepository {
  findActiveByCode(
    merchantId: Types.ObjectId | string,
    code: string,
    now: Date,
  ): Promise<VoucherDocument | null>;
  redeemAtomically(
    merchantId: Types.ObjectId | string,
    code: string,
    now: Date,
    redeemedOrderRef?: string | null,
  ): Promise<VoucherDocument | null>;
}

export const voucherRepository: VoucherRepository = {
  async findActiveByCode(
    merchantId: Types.ObjectId | string,
    code: string,
    now: Date,
  ): Promise<VoucherDocument | null> {
    return VoucherModel.findOne({
      merchantId: toObjectId(merchantId),
      code,
      status: "active",
      expiresAt: { $gt: now },
    }).exec();
  },

  async redeemAtomically(
    merchantId: Types.ObjectId | string,
    code: string,
    now: Date,
    redeemedOrderRef: string | null = null,
  ): Promise<VoucherDocument | null> {
    return VoucherModel.findOneAndUpdate(
      {
        merchantId: toObjectId(merchantId),
        code,
        status: "active",
        expiresAt: { $gt: now },
      },
      {
        $set: {
          status: "redeemed",
          redeemedAt: now,
          redeemedOrderRef,
        },
      },
      {
        new: true,
      },
    ).exec();
  },
};
