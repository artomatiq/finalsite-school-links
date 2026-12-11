const LINKS = [
  { key: "p_home", label: "Site page" },
  { key: "p-sip", label: "School Improvement Plan page" },
  { key: "p-title1", label: "Title I page" },
  { key: "r-home", label: "Resources folder" },
  { key: "g-home", label: "Gallery collection" },
];
const DISTRICT = "Example School District";

// Words that say nothing about which school it is.
const STOP = new Set(["school", "schools", "the", "of", "at", "and", "a"]);
// Abbreviations seen in location names, mapped to the word used in the JSON.
const EXPAND = {
  rd: "road", ave: "avenue", st: "saint", mt: "mount", jr: "jr",
  es: "elementary", elem: "elementary", ms: "middle", hs: "high",
  acad: "academy", ctr: "center",
};
const LEVELS = new Set(["elementary", "middle", "high"]);
// Known non-school locations. Matches the user saves by hand take precedence.
const BUILT_IN_ALIASES = {
  "District Office": DISTRICT,
  "Central Administration": DISTRICT,
};

const $ = (id) => document.getElementById(id);

// Lowercase, unify punctuation and whitespace so "J.H. Gunn" matches "JH Gunn".
function normalize(s) {
  return ` ${s.toLowerCase().replace(/[.'’]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim()} `;
}

// Ticket text may omit a trailing "School", so match on either form.
function variants(name) {
  const full = normalize(name);
  const short = full.replace(/ school $/, " ");
  return short !== full && short.trim().split(" ").length >= 2 ? [full, short] : [full];
}

function tokens(s) {
  return normalize(s).trim().split(" ")
    .map((w) => EXPAND[w] || w)
    .filter((w) => w && !STOP.has(w));
}

// ServiceNow locations look like "100 - District Office" or "101 | 101 - Central Administration".
function cleanLocation(s) {
  return s.replace(/^\s*(\d+\s*[|-]\s*)+/, "").trim();
}

// Runs inside every frame of the ticket tab. Must be self-contained.
function scrapePage() {
  const fields = [];
  const locations = [];
  const texts = [document.title];
  const isSysId = (v) => /^[0-9a-f]{32}$/.test(v);
  const visit = (root) => {
    root.querySelectorAll("input, textarea, select").forEach((el) => {
      const v = el.tagName === "SELECT" ? el.selectedOptions[0]?.text : el.value;
      if (v) fields.push(v);
    });
    // Workspace: <now-record-typeahead name="location" value="100 - ...">, <input name="location_input">.
    // Classic UI: <input id="sys_display.sc_task.location">.
    root.querySelectorAll("[name], input[id]").forEach((el) => {
      const key = el.getAttribute("name") || el.id;
      if (!/(^|\.)location(_input)?$/.test(key)) return;
      const v = (el.value ?? el.getAttribute("value") ?? "").trim();
      if (v && !isSysId(v)) locations.push(v);
    });
    root.querySelectorAll("*").forEach((el) => {
      if (el.shadowRoot) {
        texts.push(el.shadowRoot.textContent || "");
        visit(el.shadowRoot);
      }
    });
  };
  visit(document);
  texts.push(document.body?.innerText || "");
  return { fields, locations, text: texts.join("\n").slice(0, 500000) };
}

async function scanActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: scrapePage,
  });
  const fields = [];
  const locations = new Set();
  let text = "";
  for (const r of results) {
    if (!r.result) continue;
    fields.push(...r.result.fields);
    r.result.locations.forEach((l) => locations.add(cleanLocation(l)));
    text += "\n" + r.result.text;
  }
  return {
    locations: [...locations].filter(Boolean),
    fields: normalize(fields.join(" | ")),
    text: normalize(text),
  };
}

// Word-overlap match of a location name against school names. Level words
// (elementary/middle/high) only break ties or rule out a wrong level.
function matchLocation(schools, location) {
  const loc = tokens(location);
  const locWords = loc.filter((w) => !LEVELS.has(w));
  const locLevel = loc.find((w) => LEVELS.has(w));
  if (!locWords.length) return [];

  const scored = [];
  for (const school of schools) {
    const name = tokens(school.school_name);
    const hit = locWords.filter((w) => name.includes(w)).length;
    if (hit / locWords.length < 0.6) continue;
    const schoolLevel = name.find((w) => LEVELS.has(w));
    if (locLevel && schoolLevel && locLevel !== schoolLevel) continue;
    const score = hit / locWords.length + (locLevel && locLevel === schoolLevel ? 0.5 : 0) - name.length * 0.01;
    scored.push({ school, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.school);
}

// Fallback: any school name appearing anywhere on the page. A name in a form
// field outranks one only seen in page text; specific schools outrank the
// district; longer names outrank shorter ones.
function scanForSchools(schools, page) {
  const hits = [];
  for (const school of schools) {
    const v = variants(school.school_name);
    let score = 0;
    if (v.some((n) => page.fields.includes(n))) score = 2;
    else if (v.some((n) => page.text.includes(n))) score = 1;
    if (score) hits.push({ school, score });
  }
  hits.sort((a, b) =>
    b.score - a.score ||
    (a.school.school_name === DISTRICT) - (b.school.school_name === DISTRICT) ||
    b.school.school_name.length - a.school.school_name.length
  );
  // Drop schools whose name is just part of a longer school name that was also found.
  return hits
    .filter((h, _, all) => !all.some((o) =>
      o !== h && o.score >= h.score && normalize(o.school.school_name).includes(normalize(h.school.school_name))))
    .map((h) => h.school);
}

async function loadAliases() {
  const builtIn = Object.fromEntries(Object.entries(BUILT_IN_ALIASES).map(([k, v]) => [normalize(k), v]));
  return { ...builtIn, ...(await chrome.storage.local.get("aliases")).aliases };
}

async function saveAlias(location, schoolName) {
  const aliases = await loadAliases();
  aliases[normalize(location)] = schoolName;
  await chrome.storage.local.set({ aliases });
}

function showSchool(school) {
  $("detected").hidden = false;
  $("school-name").textContent = school.school_name;
  $("links").replaceChildren(
    ...LINKS.filter((l) => school[l.key]).map((l) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = school[l.key];
      a.target = "_blank";
      a.textContent = l.label;
      const small = document.createElement("small");
      small.textContent = school[l.key];
      a.append(small);
      li.append(a);
      return li;
    })
  );
}

function renderPicks(list, schools, onPick) {
  list.replaceChildren(
    ...schools.map((s) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.textContent = s.school_name;
      b.addEventListener("click", () => {
        showSchool(s);
        onPick?.(s);
      });
      li.append(b);
      return li;
    })
  );
}

async function main() {
  const schools = await (await fetch(chrome.runtime.getURL("master_school_urls.json"))).json();
  const byName = new Map(schools.map((s) => [s.school_name, s]));

  let page = null;
  try {
    page = await scanActiveTab();
  } catch (err) {
    $("status").textContent = "Can't read this tab. Search for a school below.";
  }
  const location = page?.locations[0];

  // Picking a school by hand while a location is showing teaches the extension
  // that location for next time.
  const remember = location
    ? async (s) => {
        await saveAlias(location, s.school_name);
        $("status").textContent = `Saved: "${location}" will open ${s.school_name} from now on.`;
      }
    : null;

  $("search").addEventListener("input", (e) => {
    const q = normalize(e.target.value).trim();
    renderPicks($("results"), q ? schools.filter((s) => normalize(s.school_name).includes(q)).slice(0, 50) : [], remember);
  });

  if (!page) return;

  let found = [];
  let how = "";
  if (location) {
    const alias = byName.get((await loadAliases())[normalize(location)]);
    if (alias) {
      found = [alias];
      how = "saved";
    } else {
      found = matchLocation(schools, location);
      how = "location";
    }
  }
  if (!found.length) {
    found = scanForSchools(schools, page);
    how = "page";
  }
  // A location that isn't a school (e.g. a district office) means a district-wide request.
  if (location && byName.has(DISTRICT) && (!found.length || found[0].school_name === DISTRICT)) {
    found = [byName.get(DISTRICT)];
    how = "district";
  }

  if (!found.length) {
    $("status").textContent = "No school found on this page. Search below.";
    $("search").focus();
    return;
  }

  $("status").textContent =
    how === "saved" ? `Location "${location}" (saved match):` :
    how === "location" ? `Location "${location}":` :
    how === "district" ? `Location "${location}" isn't a school, so showing district links. Wrong? Pick the school below and it will be remembered.` :
    location ? `Location "${location}" didn't match; found on the page:` :
    "Found on this page:";
  showSchool(found[0]);
  if (found.length > 1) {
    $("others").hidden = false;
    renderPicks($("other-list"), found.slice(1, 10), remember);
  }
}

main();
