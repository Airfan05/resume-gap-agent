import { me } from "/session.js";
import { resumeDetails } from "./resume-details.js";
import { headingOf } from "./sections.js";

const DB_NAME = "rga-profile";
const STORE = "profile";
const KEY = "current";

async function openDb() {
  const username = await me();
  const name = `${DB_NAME}:${username || "guest"}`;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onblocked = () => reject(new Error("The profile store is busy in another tab. Close the other tab and try again."));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run(mode, action) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const request = action(transaction.objectStore(STORE));
    transaction.oncomplete = () => {
      db.close();
      resolve(request?.result ?? null);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
    transaction.onabort = () => {
      db.close();
      reject(transaction.error || new Error("The profile transaction was aborted."));
    };
  }));
}

export function saveProfile(profile) {
  return run("readwrite", (store) => store.put(profile, KEY));
}

export function loadProfile() {
  return run("readonly", (store) => store.get(KEY)).then((value) => value || null);
}

export function clearProfile() {
  return run("readwrite", (store) => store.delete(KEY));
}

// A saved empty value is a correction too. Only absent fields follow the résumé.
export function resolveIdentity(manual = {}, details = {}) {
  return {
    displayName: manual?.displayName ?? details?.displayName ?? "",
    targetRole: manual?.targetRole ?? details?.headline ?? ""
  };
}

export function saveIdentity(identity, updatedProfile) {
  return run("readwrite", store => {
    if (updatedProfile) store.put(updatedProfile, KEY);
    return store.put(identity, "identity");
  });
}

export async function loadIdentity() {
  const manual = await run("readonly", store => store.get("identity"));
  if (manual) return manual;
  // Earlier versions used browser-wide keys. Only claim them if this is the
  // sole profile database on this browser and already contains a saved résumé.
  const saved = await loadProfile();
  if (!saved?.text || !indexedDB.databases) return {};
  const databases = await indexedDB.databases();
  if (databases.filter(db => db.name?.startsWith(DB_NAME + ":")).length !== 1) return {};
  const legacy = {};
  for (const [field, key] of [["displayName", "rga:name"], ["targetRole", "rga:role"]]) {
    const value = localStorage.getItem(key);
    if (field === "displayName" && headingOf(value)) continue;
    if (value !== null && localStorage.getItem(key + ":auto") !== "1") legacy[field] = value;
  }
  if (Object.keys(legacy).length) {
    await saveIdentity(legacy);
    for (const key of ["rga:name", "rga:role", "rga:name:auto", "rga:role:auto"]) localStorage.removeItem(key);
  }
  return legacy;
}

export function syncResumeName(text, newName) {
  const lines = text.split(/\r?\n/);
  const fold = value => value.trim().toLowerCase();
  const detected = resumeDetails(text).displayName;
  const namePart = line => line.split("|")[0].replace(/^\s*(?:[-*•·]\s*|(?:full\s+)?name\s*:\s*)?/i, "").trim();
  const existing = detected ? lines.findIndex(line => fold(namePart(line)) === fold(detected)) : -1;
  if (existing >= 0) {
    const start = lines[existing].indexOf(namePart(lines[existing]));
    if (newName) lines[existing] = lines[existing].slice(0, start) + newName + lines[existing].slice(start + namePart(lines[existing]).length);
    else if (lines[existing].includes("|")) lines[existing] = lines[existing].slice(lines[existing].indexOf("|") + 1).trimStart();
    else lines.splice(existing, 1);
    return lines.join(text.includes("\r\n") ? "\r\n" : "\n");
  }
  if (!newName || lines.some(line => fold(line) === fold(newName))) return text;
  return newName + "\n" + text;
}

export function withResumeText(profile, text) {
  const previous = resumeDetails(profile.text);
  const details = resumeDetails(text);
  const factOverrides = Object.fromEntries(Object.entries(profile.factOverrides || {}).filter(
    ([key]) => JSON.stringify(previous[key]) === JSON.stringify(details[key])
  ));
  return { ...profile, text, details, factOverrides, savedAt: Date.now() };
}
