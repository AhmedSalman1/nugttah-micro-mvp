import type { Response } from "express";

export interface BilingualMessage {
  en: string;
  ar: string;
}

export interface ApiEnvelope<T = unknown> {
  statusCode: number;
  message: BilingualMessage;
  data: T;
}

export function buildEnvelope<T>(
  statusCode: number,
  message: BilingualMessage,
  data: T,
): ApiEnvelope<T> {
  return {
    statusCode,
    message: {
      en: message.en,
      ar: message.ar,
    },
    data,
  };
}

export function sendEnvelope<T>(
  res: Response,
  statusCode: number,
  message: BilingualMessage,
  data: T,
): void {
  res.status(statusCode).json(buildEnvelope(statusCode, message, data));
}
