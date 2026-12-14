import { type ClientSession, Types } from "mongoose";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import {
  WalletHoldModel,
  type WalletHoldDocument,
  type WalletHoldReleaseReason,
} from "./wallet-hold.model.js";

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

export interface CreateWalletHoldInput {
  merchantId: Types.ObjectId | string;
  customerPhone: string;
  idempotencyKey: string;
  orderTotalMinor: number;
  amountMinor: number;
  remainingDueMinor: number;
  currency: SupportedCurrency;
  expiresAt: Date;
}

export interface WalletHoldRepository {
  findByIdempotencyKey(
    merchantId: Types.ObjectId | string,
    idempotencyKey: string,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null>;
  findByIdForMerchant(
    holdId: Types.ObjectId | string,
    merchantId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null>;
  createHold(input: CreateWalletHoldInput, session?: ClientSession): Promise<WalletHoldDocument>;
  transitionToCompleted(
    holdId: Types.ObjectId | string,
    merchantId: Types.ObjectId | string,
    now: Date,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null>;
  transitionToReleased(
    holdId: Types.ObjectId | string,
    merchantId: Types.ObjectId | string,
    now: Date,
    releaseReason: WalletHoldReleaseReason,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null>;
  findExpiredHeldBatch(now: Date, limit: number): Promise<WalletHoldDocument[]>;
}

export const walletHoldRepository: WalletHoldRepository = {
  async findByIdempotencyKey(
    merchantId: Types.ObjectId | string,
    idempotencyKey: string,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null> {
    const query = WalletHoldModel.findOne({
      merchantId: toObjectId(merchantId),
      idempotencyKey,
    });
    if (session) {
      query.session(session);
    }
    return query.exec();
  },

  async findByIdForMerchant(
    holdId: Types.ObjectId | string,
    merchantId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null> {
    const query = WalletHoldModel.findOne({
      _id: toObjectId(holdId),
      merchantId: toObjectId(merchantId),
    });
    if (session) {
      query.session(session);
    }
    return query.exec();
  },

  async createHold(
    input: CreateWalletHoldInput,
    session?: ClientSession,
  ): Promise<WalletHoldDocument> {
    const docs = await WalletHoldModel.create(
      [
        {
          merchantId: toObjectId(input.merchantId),
          customerPhone: input.customerPhone,
          idempotencyKey: input.idempotencyKey,
          orderTotalMinor: input.orderTotalMinor,
          amountMinor: input.amountMinor,
          remainingDueMinor: input.remainingDueMinor,
          currency: input.currency,
          status: "held",
          expiresAt: input.expiresAt,
          completedAt: null,
          releasedAt: null,
          releaseReason: null,
        },
      ],
      session ? { session } : undefined,
    );

    const created = docs[0];
    if (!created) {
      throw new Error("Failed to create wallet hold document");
    }

    return created;
  },

  async transitionToCompleted(
    holdId: Types.ObjectId | string,
    merchantId: Types.ObjectId | string,
    now: Date,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null> {
    return WalletHoldModel.findOneAndUpdate(
      {
        _id: toObjectId(holdId),
        merchantId: toObjectId(merchantId),
        status: "held",
        expiresAt: { $gt: now },
      },
      {
        $set: {
          status: "completed",
          completedAt: now,
        },
      },
      {
        new: true,
        ...(session ? { session } : {}),
      },
    ).exec();
  },

  async transitionToReleased(
    holdId: Types.ObjectId | string,
    merchantId: Types.ObjectId | string,
    now: Date,
    releaseReason: WalletHoldReleaseReason,
    session?: ClientSession,
  ): Promise<WalletHoldDocument | null> {
    return WalletHoldModel.findOneAndUpdate(
      {
        _id: toObjectId(holdId),
        merchantId: toObjectId(merchantId),
        status: "held",
      },
      {
        $set: {
          status: "released",
          releasedAt: now,
          releaseReason,
        },
      },
      {
        new: true,
        ...(session ? { session } : {}),
      },
    ).exec();
  },

  async findExpiredHeldBatch(now: Date, limit: number): Promise<WalletHoldDocument[]> {
    return WalletHoldModel.find({
      status: "held",
      expiresAt: { $lte: now },
    })
      .sort({ expiresAt: 1 })
      .limit(limit)
      .exec();
  },
};
