import type { BilingualMessage } from "../http/envelope.js";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly bilingualMessage: BilingualMessage;
  public readonly data: unknown;
  public readonly isOperational: boolean;

  constructor(
    statusCode: number,
    bilingualMessage: BilingualMessage,
    data: unknown = null,
    isOperational = true,
  ) {
    super(bilingualMessage.en);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.bilingualMessage = bilingualMessage;
    this.data = data;
    this.isOperational = isOperational;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  static badRequest(message: BilingualMessage, data: unknown = null): AppError {
    return new AppError(400, message, data);
  }

  static unauthorized(
    message: BilingualMessage = {
      en: "Unauthorized",
      ar: "غير مصرح بالوصول",
    },
  ): AppError {
    return new AppError(401, message, null);
  }

  static forbidden(
    message: BilingualMessage = {
      en: "Forbidden",
      ar: "الوصول مرفوض",
    },
  ): AppError {
    return new AppError(403, message, null);
  }

  static notFound(
    message: BilingualMessage = {
      en: "Resource not found",
      ar: "المورد غير موجود",
    },
  ): AppError {
    return new AppError(404, message, null);
  }

  static conflict(
    message: BilingualMessage = {
      en: "Resource conflict",
      ar: "تعارض في البيانات",
    },
    data: unknown = null,
  ): AppError {
    return new AppError(409, message, data);
  }

  static tooManyRequests(
    message: BilingualMessage = {
      en: "Too many requests, please try again later",
      ar: "تم تجاوز الحد المسموح من الطلبات، يرجى المحاولة لاحقاً",
    },
  ): AppError {
    return new AppError(429, message, null);
  }

  static serviceUnavailable(
    message: BilingualMessage = {
      en: "Service is not ready",
      ar: "الخدمة غير جاهزة حالياً",
    },
  ): AppError {
    return new AppError(503, message, null);
  }

  static internal(
    message: BilingualMessage = {
      en: "Internal server error",
      ar: "حدث خطأ داخلي في الخادم",
    },
  ): AppError {
    return new AppError(500, message, null, false);
  }
}
