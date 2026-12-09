/** Shown in place of the browser's raw fetch-failure text. */
export const NETWORK_ERROR_MESSAGE = "Network error — check your connection and try again.";

/**
 * True when an error message is the browser's "the request never reached the
 * server" TypeError from fetch(). Each engine words it differently:
 * Chrome "Failed to fetch", Firefox "NetworkError when attempting to fetch
 * resource.", Safari "Load failed".
 */
export function isNetworkFailureMessage(message: string): boolean {
  return (
    message.includes("Failed to fetch") ||
    message.includes("NetworkError") ||
    message.includes("Load failed")
  );
}
