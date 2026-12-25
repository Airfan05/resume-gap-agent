import test from "node:test";
import assert from "node:assert/strict";
import { assertFetchableUrl, nextHop, isPublicAddress, JobError } from "../src/job.mjs";

test("accepts a public https link", () => {
  assert.equal(String(assertFetchableUrl("https://jobs.example.com/role")), "https://jobs.example.com/role");
});

test("loopback needs the explicit flag", () => {
  assert.throws(() => assertFetchableUrl("http://127.0.0.1:8097/fixtures/job.html"), JobError);
  assert.equal(String(assertFetchableUrl("http://127.0.0.1:8097/x", true)), "http://127.0.0.1:8097/x");
});

test("private ranges stay blocked even with the flag", () => {
  for (const url of ["http://10.1.2.3/job", "http://192.168.0.4/job", "http://172.20.1.1/job", "http://169.254.169.254/latest"]) {
    assert.throws(() => assertFetchableUrl(url, true), /Private network/, url);
  }
});

test("rejects other schemes and embedded credentials", () => {
  assert.throws(() => assertFetchableUrl("file:///C:/secrets.txt", true), /http/);
  assert.throws(() => assertFetchableUrl("ftp://example.com/job"), /http/);
  assert.throws(() => assertFetchableUrl("https://user:pass@example.com/job"), /credentials/);
});

test("rejects junk", () => {
  assert.throws(() => assertFetchableUrl("not a link"), /valid link/);
});

test("blocks IPv6 private, link-local and mapped addresses", () => {
  for (const url of ["http://[fd00::1]/x", "http://[fc12::1]/x", "http://[fe80::1]/x", "http://[::ffff:10.0.0.5]/x"]) {
    assert.throws(() => assertFetchableUrl(url, true), /Private network/, url);
  }
});

test("IPv6 loopback follows the same flag as IPv4", () => {
  assert.throws(() => assertFetchableUrl("http://[::1]:8097/x"), /Local/);
  assert.equal(String(assertFetchableUrl("http://[::1]:8097/x", true)), "http://[::1]:8097/x");
});

test("redirect hops are validated before the next request", () => {
  assert.throws(() => nextHop(new URL("https://jobs.example.com/a"), "https://10.1.2.3/b"), /Private network/);
  assert.throws(() => nextHop(new URL("https://jobs.example.com/a"), "http://[fd00::1]/b"), /Private network/);
  const relative = nextHop(new URL("https://jobs.example.com/a/b"), "/c");
  assert.equal(relative.href, "https://jobs.example.com/c");
});

test("address classification covers IPv4, IPv6 and CGNAT", () => {
  for (const ip of ["10.1.2.3", "127.0.0.1", "192.168.1.5", "172.20.0.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
  assert.equal(isPublicAddress("127.0.0.1", true), true);
});
