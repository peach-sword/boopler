import { isLogId, revisionHeader, turnIdHeader } from "./phone-log.ts";

// The phone names each turn with its own log ID. The companion echoes a valid
// one with its revision on every /v1/turn answer and logs it with the turn, so
// both logs of one turn can be joined. Anything else is ignored, not stored.
export const claimedTurnId = (request: Request) => {
  const value = request.headers.get(turnIdHeader);
  return value !== null && isLogId(value) ? value : undefined;
};

export const correlationHeaders = (
  revision: string,
  turnId: string | undefined,
): Record<string, string> => ({
  [revisionHeader]: revision,
  ...(turnId === undefined ? {} : { [turnIdHeader]: turnId }),
});

// An unpaired caller (401) learns nothing about the build.
export const withCorrelation = (response: Response, headers: Readonly<Record<string, string>>) => {
  if (response.status === 401) return response;
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
};
