// Production transport for provider adapters. Tests inject their own; this is the only
// place in lib/providers that touches the network.
//
// Contract: transport({ url, method, headers, body, signal, redirect })
//   -> Promise<{ status: number, body: AsyncIterable<Uint8Array | string> | null }>
// `redirect` is passed straight to fetch; adapters pass "error" so a 3xx throws instead of
// following to another host with the Authorization header.

export async function fetchTransport({ url, method, headers, body, signal, redirect }) {
  const res = await fetch(url, { method, headers, body, signal, redirect });
  return { status: res.status, body: res.body };
}
