function normalizeBasePath(raw: string | undefined): string {
  if (!raw) return "";
  return `/${raw.replace(/^\/+|\/+$/g, "")}`.replace(/^\/$/, "");
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  const value = (raw ?? "").trim() || fallback;
  return value.replace(/\/+$/, "");
}

const DEFAULT_API_BASE_URL = "https://swap-alien-api.sbagambisa.workers.dev";
const DEFAULT_DEEPLINK = "https://alien.app/miniapp/swap-alien";

export const publicConfig = Object.freeze({
  apiBaseUrl: normalizeBaseUrl(
    process.env.NEXT_PUBLIC_API_BASE_URL,
    DEFAULT_API_BASE_URL,
  ),
  deeplink: (
    process.env.NEXT_PUBLIC_MINIAPP_DEEPLINK ?? DEFAULT_DEEPLINK
  ).trim(),
  basePath: normalizeBasePath(process.env.NEXT_PUBLIC_BASE_PATH),
});

export interface ConfigValidation {
  valid: boolean;
  errors: string[];
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    if (url.protocol !== "http:") return false;
    return url.hostname === "localhost" || url.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export function validatePublicConfig(): ConfigValidation {
  const errors: string[] = [];

  if (!isValidHttpUrl(publicConfig.apiBaseUrl)) {
    errors.push("API base URL is missing or invalid.");
  }
  if (!isValidHttpUrl(publicConfig.deeplink)) {
    errors.push("Mini app deeplink is missing or invalid.");
  }
  if (
    process.env.NEXT_PUBLIC_BASE_PATH &&
    !process.env.NEXT_PUBLIC_BASE_PATH.startsWith("/")
  ) {
    errors.push("Base path must start with a slash.");
  }

  return { valid: errors.length === 0, errors };
}
