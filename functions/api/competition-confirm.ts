
/** Cloudflare Pages competition confirmation proxy for CoachVision. */
type Environment = {
  EARLY_ACCESS_PROXY_SECRET?: string;
  COMPETITION_CONFIRM_ENDPOINT?: string;
  COMPETITION_ENABLED?: string;
};

type PagesContext = {
  request: Request;
  env: Environment;
};

const ORIGINS = [
  "https://www.coachvision.tech",
  "https://coachvision.tech",
  "https://coachvision-website.pages.dev",
] as const;
const ENDPOINT =
  "https://app.coachvision.tech/api/public/competition-confirm";

export async function forwardCompetitionConfirmation(
  context: PagesContext,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  const { request, env } = context;
  const headers = { "Cache-Control": "no-store" };


  const reply = (status: number, error: string) =>
    Response.json({ error }, { status, headers });

  // Keep confirmation disabled unless all production settings are valid.
  if (
    env.COMPETITION_ENABLED !== "true" ||
    !env.EARLY_ACCESS_PROXY_SECRET ||
    env.COMPETITION_CONFIRM_ENDPOINT !== ENDPOINT
  ) {

    return reply(503, "Confirmation is not available yet.");
  }

  if (request.method !== "POST") {
    return reply(405, "Use POST.");
  }

  const origin = request.headers.get("origin") ?? "";
  if (
    !ORIGINS.includes(origin as typeof ORIGINS[number]) ||
    new URL(request.url).origin !== origin
  ) {

    return reply(403, "Request not allowed.");
  }

  if (
    request.headers
      .get("content-type")
      ?.split(";")[0]
      .trim()
      .toLowerCase() !== "application/json"
  ) {

    return reply(415, "Send JSON.");
  }

  const ip = request.headers.get("cf-connecting-ip");

  if (!ip || ip.length > 45) {

    return reply(503, "Confirmation is temporarily unavailable.");
  }

  const ipv4 =
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) &&
    ip
      .split(".")
      .every(
        (part) =>
          Number(part) <= 255 &&
          String(Number(part)) === part
      );

  let ipv6 = false;

  if (/^[\da-f:]+$/i.test(ip) && ip.includes(":")) {
    try {
      ipv6 = new URL(`http://[${ip}]/`).hostname.startsWith("[");
    } catch {
      ipv6 = false;
    }
  }

  if (!ipv4 && !ipv6) {

    return reply(503, "Confirmation is temporarily unavailable.");
  }

  const length = request.headers.get("content-length");

  if (
    length &&
    (!/^\d+$/.test(length) || Number(length) > 1024)
  ) {

    return reply(413, "Submission is too large.");
  }

  const reader = request.body?.getReader();

  if (!reader) {

    return reply(400, "Invalid submission.");
  }

  try {
    const chunks: Uint8Array[] = [];
    let size = 0;

    while (true) {
      const next = await reader.read();
      if (next.done) break;

      size += next.value.byteLength;

      if (size > 1024) {
        await reader.cancel();

        return reply(413, "Submission is too large.");
      }

      chunks.push(next.value);
    }

    const bytes = new Uint8Array(size);
    let offset = 0;

    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }



    const response = await fetcher(ENDPOINT, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
      body: bytes,
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "x-signup-proxy-secret": env.EARLY_ACCESS_PROXY_SECRET,
        "x-signup-client-ip": ip,
      },
    });





    if (!response.headers.get("content-type")?.includes("application/json")) {

      return reply(503, "Confirmation is temporarily unavailable.");
    }

    const responseBody = await response.text();

    if (responseBody.length > 4096) {

      return reply(503, "Confirmation is temporarily unavailable.");
    }

    let result: {
      ok?: unknown;
      error?: unknown;
      message?: unknown;
    };

    try {
      result = JSON.parse(responseBody);
    } catch {

      return reply(503, "Confirmation is temporarily unavailable.");
    }

    if (response.status === 200 && result.ok === true) {
      const alreadyConfirmed =
        result.message ===
        "Your competition entry has already been confirmed.";

      return Response.json({
        ok: true,
        message: alreadyConfirmed
          ? "Your competition entry has already been confirmed."
          : "Your competition entry is confirmed. Good luck!",
      }, { headers });
    }

    const status = [400, 403, 410, 413, 415, 429, 503]
      .includes(response.status)
      ? response.status
      : 503;

    const messages: Record<number, string> = {
      400: "Invalid confirmation link.",
      403: "Request not allowed.",
      410: "This confirmation link has expired or the competition has closed.",
      413: "Submission is too large.",
      415: "Send JSON.",
      429: "Too many attempts. Please try later.",
      503: "Confirmation is temporarily unavailable.",
    };

    return Response.json({
      error: messages[status],
    }, {
      status,
      headers: {
        ...headers,
        ...(status === 429 ? { "Retry-After": "600" } : {}),
      },
    });

  } catch {
  return reply(503, "Confirmation is temporarily unavailable.");
} finally {
  reader.releaseLock();
}
}

export const onRequest = (context: PagesContext) =>
  forwardCompetitionConfirmation(context);
