import { afterEach, describe, expect, it } from "vitest";
import { resolvePgTestDatabaseUrl } from "./db-safety";

const originalTestUrl = process.env.TEST_PG_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;

afterEach(() => {
  if (originalTestUrl === undefined) {
    delete process.env.TEST_PG_DATABASE_URL;
  } else {
    process.env.TEST_PG_DATABASE_URL = originalTestUrl;
  }
  if (originalDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = originalDatabaseUrl;
  }
});

describe("PostgreSQL test database safety gate", () => {
  it("requires an explicit TEST_PG_DATABASE_URL and never falls back", () => {
    delete process.env.TEST_PG_DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://localhost/yakledger_test";
    expect(() => resolvePgTestDatabaseUrl()).toThrow(/TEST_PG_DATABASE_URL is required/);
  });

  it("rejects non-loopback hosts", () => {
    process.env.TEST_PG_DATABASE_URL =
      "postgresql://tester:secret@example.com:5432/yakledger_test";
    expect(() => resolvePgTestDatabaseUrl()).toThrow(/non-loopback host/);
  });

  it("rejects protected database names", () => {
    process.env.TEST_PG_DATABASE_URL =
      "postgresql://tester:secret@127.0.0.1:55433/postgres";
    expect(() => resolvePgTestDatabaseUrl()).toThrow(/protected database/);
  });

  it("rejects names that do not identify a dedicated test database", () => {
    process.env.TEST_PG_DATABASE_URL =
      "postgresql://tester:secret@127.0.0.1:55433/yakledger_safety";
    expect(() => resolvePgTestDatabaseUrl()).toThrow(/protected database|must contain "test"/);
  });

  it("accepts an explicit loopback disposable test database URL", () => {
    const url =
      "postgresql://tester:secret@127.0.0.1:55433/yakledger_safety_test";
    process.env.TEST_PG_DATABASE_URL = url;
    expect(resolvePgTestDatabaseUrl()).toBe(url);
  });
  it("accepts IPv6 loopback when explicitly configured", () => {
    const url =
      "postgresql://tester:secret@[::1]:55433/yakledger_ipv6_safety_test";
    process.env.TEST_PG_DATABASE_URL = url;
    expect(resolvePgTestDatabaseUrl()).toBe(url);
  });
});
