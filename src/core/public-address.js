import { BlockList, isIP } from "node:net";

/**
 * Networks that aren't the public internet. 198.18.0.0/15 is left out, though
 * it is reserved for testing: some VPN and proxy apps answer every lookup with
 * an address in it, and pass the connection on to the real one.
 *
 * @type {[string, number][]}
 */
const privateIPv4 = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

/** @type {[string, number][]} */
const privateIPv6 = [
  ["::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  // An IPv4 address is hidden inside each of these, and nothing uses them now.
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
];

const privateNetworks = new BlockList();
for (const [network, prefix] of privateIPv4) {
  // This also covers the same addresses written as IPv6, such as ::ffff:10.0.0.1.
  privateNetworks.addSubnet(network, prefix, "ipv4");
  // A network with only IPv6 reaches IPv4 addresses through this prefix.
  privateNetworks.addSubnet(`64:ff9b::${network}`, 96 + prefix, "ipv6");
}
for (const [network, prefix] of privateIPv6)
  privateNetworks.addSubnet(network, prefix, "ipv6");

/**
 * Whether an IP address is on the public internet, and not this computer or
 * the network it is on.
 *
 * @param {string} address
 * @returns {boolean}
 */
export function isPublicAddress(address) {
  const version = isIP(address);
  return (
    version !== 0 &&
    !privateNetworks.check(address, version === 6 ? "ipv6" : "ipv4")
  );
}
