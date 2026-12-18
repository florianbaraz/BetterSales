import { NextResponse } from "next/server";
import {
  isApiError,
  type ApiError,
  type ApiOk,
} from "@/src/server/handlers";

export function toNextResponse<T>(
  result: ApiOk<T> | ApiError,
): NextResponse {
  if (isApiError(result)) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result.data, { status: result.status });
}
