import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveResources,
  normalizeSkill,
  assertAllowedUrl,
  catalogKeyFor,
  relatedKeyFor,
  ALLOWED_HOSTS
} from "../src/courses.mjs";

const CATALOG = {
  kubernetes: [
    { title: "Kubernetes for Developers", provider: "Linux Foundation", url: "https://training.linuxfoundation.org/training/kubernetes-for-developers/", free: false }
  ]
};

test("normalizes skill keys", () => {
  assert.equal(normalizeSkill("Node.js"), "nodejs");
  assert.equal(normalizeSkill("CI/CD"), "cicd");
  assert.equal(normalizeSkill("C++"), "cpp");
  assert.equal(normalizeSkill("  Machine Learning "), "machinelearning");
});

test("curated courses are returned alone, without search padding", () => {
  const out = resolveResources("Kubernetes", { catalog: CATALOG, limit: 3 });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "course");
  assert.equal(out[0].provider, "Linux Foundation");
  assert.ok(out.every((r) => r.kind === "course"));
});

test("the highest rated course comes first", () => {
  const catalog = {
    docker: [
      { title: "Low rated", provider: "Coursera", url: "https://www.coursera.org/learn/a", free: false, rating: 4.1 },
      { title: "Top rated", provider: "edX", url: "https://www.edx.org/learn/b", free: false, rating: 4.8, ratings: 9000 },
      { title: "Unrated", provider: "Udacity", url: "https://www.udacity.com/course/c", free: false }
    ]
  };
  const out = resolveResources("Docker", { catalog, limit: 2 });
  assert.deepEqual(out.map((r) => r.title), ["Top rated", "Low rated"]);
});

test("no catalogue entry returns nothing instead of a search page", () => {
  assert.deepEqual(resolveResources("Zig lang", { catalog: CATALOG, limit: 3 }), []);
});

test("a synonym borrows the related catalogued skill", () => {
  const catalog = {
    fttx: [
      { title: "FTTx Basics", provider: "NCTI", url: "https://ncti.com/fttx-basics", free: false }
    ]
  };
  const out = resolveResources("FTTH", { catalog });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "course");
  assert.equal(out[0].relatedSkill, "FTTx");
});

test("rejects http, foreign hosts and junk", () => {
  assert.throws(() => assertAllowedUrl("http://www.coursera.org/learn/x"), /HTTPS/);
  assert.throws(() => assertAllowedUrl("https://coursera.org.evil.com/learn/x"), /not allowed/);
  assert.throws(() => assertAllowedUrl("https://example.com/x"), /not allowed/);
  assert.throws(() => assertAllowedUrl("not a url"), /valid URL/);
});

test("FTTx service assurance resolves to the exact curated skill", () => {
  assert.equal(catalogKeyFor("FTTx service assurance"), "fttxserviceassurance");
  const out = resolveResources("FTTx service assurance");
  assert.ok(out.length >= 1, "no FTTx resource");
  assert.ok(out.every((r) => r.kind === "course"), "a non-course link was returned");
  assert.ok(out.every((r) => !/\/search/.test(r.url)), "a search link was returned");
  assert.ok(out.some((r) => /fttx/i.test(r.title)), out.map((r) => r.title).join(", "));
});

test("unrelated words do not borrow FTTx or network operations", () => {
  for (const skill of ["Responsive web design", "Sponsorship management", "Correspondence handling", "Neural Networks", "Go-to-market strategy", "Social security", "Penetration testing", "Fiber channel", "Node management"]) {
    assert.equal(catalogKeyFor(skill), null, skill);
    assert.equal(relatedKeyFor(skill), null, skill);
    assert.deepEqual(resolveResources(skill), [], skill);
  }
});

test("head or tail words still resolve real skills", () => {
  assert.equal(catalogKeyFor("Strong SQL"), "sql");
  assert.equal(catalogKeyFor("AWS services"), "aws");
  assert.equal(catalogKeyFor("Production Kubernetes"), "kubernetes");
  assert.equal(catalogKeyFor("Fiber optics"), "fiber");
  assert.equal(catalogKeyFor("Testing"), "testing");
});

test("every allowlisted host passes", () => {
  for (const host of ALLOWED_HOSTS) {
    assert.equal(assertAllowedUrl(`https://${host}/x`), `https://${host}/x`);
  }
});

test("aliases resolve a skill to the curated catalogue", () => {
  const catalog = {
    kubernetes: [{ title: "Kubernetes", provider: "Linux Foundation", url: "https://training.linuxfoundation.org/training/introduction-to-kubernetes/", free: true }],
    postgresql: [{ title: "PostgreSQL", provider: "Coursera", url: "https://www.coursera.org/learn/postgresql", free: false }]
  };
  assert.equal(resolveResources("k8s", { catalog })[0].kind, "course");
  assert.equal(resolveResources("Postgres", { catalog })[0].kind, "course");
  assert.deepEqual(resolveResources("EKS", { catalog }), []);
});

test("a modified skill name still finds the catalogue entry", () => {
  const catalog = {
    kubernetes: [{ title: "Kubernetes", provider: "Linux Foundation", url: "https://training.linuxfoundation.org/training/introduction-to-kubernetes/", free: true }],
    git: [{ title: "Git", provider: "Coursera", url: "https://www.coursera.org/learn/git", free: false }]
  };
  assert.equal(resolveResources("Production Kubernetes", { catalog })[0].kind, "course");
  assert.equal(resolveResources("Strong SQL", { catalog: { sql: catalog.git } })[0].kind, "course");
  assert.deepEqual(resolveResources("Digital marketing", { catalog }), []);
});

test("a null rating is stored as null, not zero", () => {
  const catalog = {
    docker: [
      { title: "Null rated", provider: "Coursera", url: "https://www.coursera.org/learn/n", free: false, rating: null },
      { title: "Unrated", provider: "edX", url: "https://www.edx.org/learn/m", free: false }
    ]
  };
  const out = resolveResources("Docker", { catalog });
  assert.equal(out.find((r) => r.title === "Null rated").rating, null);
  assert.equal(out.find((r) => r.title === "Unrated").rating, null);
});

test("limit is respected and no duplicate urls", () => {
  const catalog = {
    docker: [
      { title: "A", provider: "Coursera", url: "https://www.coursera.org/learn/a", free: false, rating: 4.7 },
      { title: "B", provider: "edX", url: "https://www.edx.org/learn/b", free: false, rating: 4.5 },
      { title: "C", provider: "Udacity", url: "https://www.udacity.com/course/c", free: false, rating: 4.1 }
    ]
  };
  const out = resolveResources("Docker", { catalog, limit: 2 });
  assert.equal(out.length, 2);
  assert.equal(new Set(out.map((r) => r.url)).size, 2);
});
