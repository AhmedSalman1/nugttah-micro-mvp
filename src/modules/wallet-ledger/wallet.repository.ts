import { type ClientSession, Types } from "mongoose";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import { WalletModel, type WalletDocument } from "./wallet.model.js";

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

export interface WalletRepository {
  findByPhone(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    session?: ClientSession,
  ): Promise<WalletDocument | null>;
  creditOrAdjustBalance(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    currency: SupportedCurrency,
    deltaMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument>;
  reserveHoldAtomically(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    amountMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument | null>;
  confirmHoldDebit(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    amountMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument | null>;
  releaseHoldAmount(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    amountMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument | null>;
}

export const walletRepository: WalletRepository = {
  async findByPhone(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    session?: ClientSession,
  ): Promise<WalletDocument | null> {
    const query = WalletModel.findOne({
      merchantId: toObjectId(merchantId),
      customerPhone,
    });
    if (session) {
      query.session(session);
    }
    return query.exec();
  },

  async creditOrAdjustBalance(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    currency: SupportedCurrency,
    deltaMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument> {
    const merchantObjectId = toObjectId(merchantId);
    const wallet = await WalletModel.findOneAndUpdate(
      {
        merchantId: merchantObjectId,
        customerPhone,
      },
      {
        $inc: { currentBalanceMinor: deltaMinor },
        $setOnInsert: {
          merchantId: merchantObjectId,
          customerPhone,
          currency,
          heldBalanceMinor: 0,
        },
      },
      {
        upsert: true,
        new: true,
        ...(session ? { session } : {}),
      },
    ).exec();

    if (!wallet) {
      throw new Error("Failed to upsert customer wallet");
    }

    return wallet;
  },

  async reserveHoldAtomically(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    amountMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument | null> {
    return WalletModel.findOneAndUpdate(
      {
        merchantId: toObjectId(merchantId),
        customerPhone,
        $expr: {
          $gte: [{ $subtract: ["$currentBalanceMinor", "$heldBalanceMinor"] }, amountMinor],
        },
      },
      {
        $inc: { heldBalanceMinor: amountMinor },
      },
      {
        new: true,
        ...(session ? { session } : {}),
      },
    ).exec();
  },

  async confirmHoldDebit(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    amountMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument | null> {
    return WalletModel.findOneAndUpdate(
      {
        merchantId: toObjectId(merchantId),
        customerPhone,
        heldBalanceMinor: { $gte: amountMinor },
      },
      {
        $inc: {
          currentBalanceMinor: -amountMinor,
          heldBalanceMinor: -amountMinor,
        },
      },
      {
        new: true,
        ...(session ? { session } : {}),
      },
    ).exec();
  },

  async releaseHoldAmount(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    amountMinor: number,
    session?: ClientSession,
  ): Promise<WalletDocument | null> {
    return WalletModel.findOneAndUpdate(
      {
        merchantId: toObjectId(merchantId),
        customerPhone,
        heldBalanceMinor: { $gte: amountMinor },
      },
      {
        $inc: { heldBalanceMinor: -amountMinor },
      },
      {
        new: true,
        ...(session ? { session } : {}),
      },
    ).exec();
  },
};
