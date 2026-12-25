// A job posting mixes skills with conditions of employment. Only skills can be
// closed by a course, so the kind is decided here, not by the model. Patterns are
// narrow on purpose: "hybrid cloud" and "high availability" are skills.
const MONTHS = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const NUMBERS = "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\d+)";

const LOGISTICS = [
  /\b(?:your|my|candidate|applicant|internship|position|role) availability\b/i,
  /\bavailability (?:from|for|during|to start)\b/i,
  /\bavailable (?:from|to|for|immediately|until)\b/i,
  /\binternship (?:period|duration|start|availability|placement)\b/i,
  /\bstart(?:ing|s)? (?:date|in|from|on)\b/i,
  new RegExp(`\\b(?:starting|beginning|commencing|from) (?:in )?${MONTHS}\\b`, "i"),
  new RegExp(`\\b(?:commit|commitment|available|join)\\w* (?:for )?(?:up to )?${NUMBERS}[- ]month`, "i"),
  new RegExp(`\\b${NUMBERS}[- ]month (?:commitment|internship|period|placement|duration)\\b`, "i"),
  /\binternship duration\b/i,
  /\bwork authori[sz]ation\b/i,
  /\b(?:work )?visa (?:sponsorship|status|required|support)\b/i,
  /\bright to work\b/i,
  /\blocation\s*:/i,
  /\b(?:office|based) (?:in|at)\b/i,
  /\b(?:must be|candidates? (?:must )?be) (?:a )?\w+ citizen\b/i,
  /\b(?:citizenship|permanent resident|security clearance)\b/i,
  /\b(?:contract|fixed[- ]term|temporary) (?:position|role|job|employment)\b/i,
  /\bimmediate(?:ly)? (?:start|available)\b/i,
  /\bfinal[- ]year\b/i,
  /\bpenultimate\b/i,
  /\bown (?:transport|laptop|equipment|device)\b/i,
  /\b(?:fully )?remote (?:work|role|position)\b/i,
  /\bon-?site (?:work|role|position|in)\b/i,
  /\bhybrid (?:work|role|position|arrangement)\b/i,
  /\brelocat/i,
  /\bnotice period\b/i,
  /\b(?:full|part)[- ]time\b/i,
  /\bshift (?:work|pattern|rotation)\b/i,
  /\b(?:salary|compensation)\b/i,
  /\b(?:english|bahasa|mandarin|cantonese|tamil|spanish|french)(?: language)? (?:proficiency|fluency)\b/i,
  /\bwilling to (?:travel|relocate)\b/i
];

const EDUCATION = [
  /\b(?:bachelor|master)(?:'s)? (?:degree|of|in)\b/i,
  /\b(?:degree|diploma|phd|doctorate)\b/i,
  /\b(?:bsc|msc|mba|beng|meng)\b/i,
  /\b(?:bs|ba|ms|ma)\s+(?:in|of)\b/i
];

const EXPERIENCE = [
  /\b\d+\+? years?\b/i,
  new RegExp(`\\b${NUMBERS}\\+? years?\\b`, "i"),
  /\byears? of experience\b/i
];

export function classifyRequirement(text) {
  const value = String(text || "");
  if (LOGISTICS.some((re) => re.test(value))) return "logistics";
  if (EDUCATION.some((re) => re.test(value))) return "education";
  if (EXPERIENCE.some((re) => re.test(value))) return "experience";
  return "skill";
}

export function needsCourse(kind) {
  return kind === "skill";
}

// The model can miss an explicit availability line. These lines are shown to
// both passes so the decision is made with the evidence in front of it.
const SIGNAL = new RegExp(`\\b(?:available|availability|start|commenc|commit|month|duration|${MONTHS})\\b`, "i");

export function resumeSignals(text, limit = 6) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 3 && SIGNAL.test(line) && line.split(/\s+/).length <= 25)
    .slice(0, limit);
}
