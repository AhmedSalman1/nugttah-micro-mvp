import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { z } from "zod";

export interface ValidationSchemas {
  body?: z.ZodType;
  params?: z.ZodType;
  query?: z.ZodType;
  headers?: z.ZodType;
}

export interface ValidatedRequestData {
  body?: unknown;
  params?: unknown;
  query?: unknown;
  headers?: unknown;
}

export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const validated: ValidatedRequestData = {};

    if (schemas.headers) {
      validated.headers = schemas.headers.parse(req.headers);
    }

    if (schemas.params) {
      const parsedParams = schemas.params.parse(req.params);
      validated.params = parsedParams;
      req.params = parsedParams as Request["params"];
    }

    if (schemas.query) {
      validated.query = schemas.query.parse(req.query);
    }

    if (schemas.body) {
      const parsedBody = schemas.body.parse(req.body);
      validated.body = parsedBody;
      req.body = parsedBody;
    }

    res.locals["validated"] = validated;
    next();
  };
}
