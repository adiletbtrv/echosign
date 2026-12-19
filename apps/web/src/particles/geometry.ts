// The point cloud is uniformly sampled, so each prefix retains the whole hand.
export const stride = 22;
export const mobilePoints = 22000;
export const maxPoints = 36000;

export async function loadGeometry(signal: AbortSignal) {
  const mobile = window.matchMedia?.("(max-width: 760px)").matches ?? window.innerWidth <= 760;
  const headers = mobile ? { Range: `bytes=0-${mobilePoints * stride - 1}` } : undefined;
  const response = await fetch("/motion/count.bin", { headers, signal });
  if (!response.ok) throw new Error("Palm unavailable");
  return response.arrayBuffer();
}
