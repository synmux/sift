import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicAddress } from "../src/core/public-address.js";

test("only addresses on the public internet count as public", () => {
  for (const address of [
    "8.8.8.8",
    "172.32.0.1",
    "100.128.0.1",
    // What some VPN and proxy apps answer for every site.
    "198.18.0.1",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
    // How a network with only IPv6 reaches an IPv4 site.
    "64:ff9b::808:808",
  ])
    assert.equal(isPublicAddress(address), true, address);
  for (const address of [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "127.8.8.8",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:192.168.1.1",
    "::ffff:a00:1",
    "64:ff9b::c0a8:101",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "not an address",
    "",
  ])
    assert.equal(isPublicAddress(address), false, address);
});
