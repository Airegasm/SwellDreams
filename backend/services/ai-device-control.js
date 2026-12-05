/**
 * AI Device Control - Parses device commands from LLM output
 *
 * Allows the AI model to control devices by including simple tags in responses:
 *
 * Basic On/Off:
 *   [pump on]  [pump off]
 *   [vibe on]  [vibe off]
 *   [tens on]  [tens off]
 *
 * Pulse Mode (quick on/off bursts):
 *   [pump:pulse:3]   - 3 quick pulses (0.5s on, 0.5s off)
 *   [vibe:pulse:5]   - 5 quick pulses
 *
 * Timed Mode (run for X seconds then auto-off):
 *   [pump:timed:30]  - Run for 30 seconds then turn off
 *   [vibe:timed:60]  - Run for 60 seconds then turn off
 *
 * Cycle Mode (repeated on/off cycles):
 *   [pump:cycle:5:10:3]   - 5s on, 10s off, repeat 3 times
 *   [vibe:cycle:3:8:0]    - 3s on, 8s off, repeat infinitely (0 = infinite)
 *   Format: [device:cycle:onDuration:interval:cycles]
 *
 * The commands are parsed out, executed, and stripped from the displayed message.
 */

const { createLogger } = require('../utils/logger');
const log = createLogger('AIDeviceControl');

// Absolute hard ceiling for any single device-on duration (seconds).
// Applied at EVERY device-on timer site as a final safety clamp,
// independent of per-character / global settings. Matches server.js.
const MAX_ON_SECONDS = 1800; // 30 minutes

// Command patterns
// Case-insensitive (i flag), allows flexible whitespace inside brackets
const DEVICE_COMMAND_PATTERN = /\[\s*(pump|vibe|tens)\s+(on|off)\s*\]/gi;
// [CustomDevice:device_name:on|off|timed:secs] — named 120V appliances on a Custom Device outlet.
// Execution is delegated to the server via setCustomDeviceHook (this module stays hardware-agnostic).
const CUSTOM_DEVICE_PATTERN = /\[\s*CustomDevice\s*:\s*([^:\[\]]+?)\s*:\s*(on|off|timed)(?:\s*:\s*(\d+))?\s*\]/gi;
const CUSTOM_DEVICE_MALFORMED = /\[\s*CustomDevice\b[^\]]*\]/gi; // strip-only net for broken variants
let customDeviceHook = null; // async ({name, action, duration}) => boolean — set by server.js
function setCustomDeviceHook(fn) { customDeviceHook = fn; }
const PULSE_COMMAND_PATTERN = /\[\s*(pump|vibe|tens):pulse:(\d+)\s*\]/gi;
const TIMED_COMMAND_PATTERN = /\[\s*(pump|vibe|tens):timed:(\d+)\s*\]/gi;
const CYCLE_COMMAND_PATTERN = /\[\s*(pump|vibe|tens):cycle:(\d+):(\d+):(\d+)\s*\]/gi;

// Cloud-API device brands whose rate limits can't tolerate rapid pulse bursts (many on/off calls in a
// few seconds). Pulse is auto-downgraded to a single ON on these. LOCAL brands (kasa/kasa-klap legacy,
// tapo, homeassistant, shelly, esphome, tasmota, simulated) talk on the LAN and pulse fine.
const CLOUD_GATED_BRANDS = new Set(['tuya', 'govee', 'wyze']);
function isCloudGatedDevice(device) {
  return !!device && CLOUD_GATED_BRANDS.has(String(device.brand || '').toLowerCase());
}

// Loose pattern to catch ANY pump/vibe/tens-shaped bracket fragment, including
// malformed ones (e.g. [pump:timed:], [pump : on], [pump:cycle:5]) that the strict
// command patterns above would not match. Used ONLY for stripping from user-visible
// text — never for issuing commands.
const MALFORMED_DEVICE_TAG_PATTERN = /\[\s*(pump|vibe|tens)\b[^\]]*\]/gi;

// Phrases that indicate the LLM is describing pump activity (used for reinforcement)
// These patterns use word boundaries and flexible matching with wildcards
// Prose ON-detection is TWO-TIER and SENTENCE-SCOPED (see detectPumpActivityPhrases):
//   STRONG — the sentence itself names the device or moves air INTO a body; fires alone.
//   WEAK   — control-hardware gestures (dials/switches/buttons/wrists) that are only pump-related
//            in context; fires ONLY when the same or an adjacent sentence contains a device noun
//            (DEVICE_CONTEXT). This kills the keyword-without-context false positives: "pushed her
//            buttons", "grips the door handle", "turned away, fighting for control", "adrenaline
//            kicks in", "cranks up the music", "the steady rhythm of their...".
const PUMP_STRONG_PHRASES = [
  // Direct pump operation (device named in-sentence)
  /\b(turn|turns|turned|turning)\s+(on|up)\s+\w*\s*(pump|compressor|machine)\b/i,
  /\b(turn|turns|turned|turning)\s+(?:the\s+)?(pump|compressor|machine)\s+(up|on|higher)\b/i,
  /\b(start|starts|started|starting)\s+\w*\s*(pump|compressor|machine)\b/i,
  /\b(activate|activates|activated|activating)\s+\w*\s*(pump|compressor|machine)\b/i,
  /\b(engage|engages|engaged|engaging)\s+\w*\s*(pump|compressor|machine)\b/i,
  /\b(start|starts|started|starting)\s+(?:the\s+)?(pump|machine|compressor|inflation)\b/i,

  // Pump state/activity (device is the subject)
  /\bpump\s+(begins?|starts?|activates?|continues?|runs?|running|hums?|humming|whirs?|whirring)\b/i,
  /\bpump\s+is\s+(on|running|active|going)\b/i,
  /\b(the\s+)?(pump|machine)\b\s+(kicks|springs?|whirs?|hums?|roars?|comes?)\s*(in|into|to\s+life|alive|on)/i,
  /\b(machine|device|pump|compressor|motor)\b\s+(whirs?|hums?|roars?|buzzes?|comes?|springs?|kicks?)\s*(to\s+life|alive|into\s+action|on)/i,
  /\b(pump|machine|compressor|motor)\b\s+(roar|roars|roaring|whir|whirs|whirring|hum|hums|humming)/i,
  /\b(motor|pump|compressor)\b\s+(hum|hums|humming)\s+(loud|louder|loudly)/i,
  /\b(motor|pump|compressor|machine)\b\s+(hum|hums|humming)\s+at\s+(a\s+)?(higher|lower|faster|slower|steady|constant)\s+(pitch|speed|rate|pace)/i,
  /\b(air\s+)?pump\b\s+kicks\s+on/i,
  /\b(air\s+)?(pump|compressor)\b\s+springs\s+to\s+life/i,
  /\b(the\s+)?(machine|pump|compressor|device)\b\s+whirs\s+to\s+life/i,
  /\b(motor|pump|compressor|machine)\s+(speed|pitch|tone|rpm)\s+(changes?|shifts?|increases?|rises?)/i,
  // Pump rhythm/pace WITH a state-change verb (bare "rhythm quickens" was a sex-scene false positive)
  /\bpump'?s?\s+(cycle|rhythm|pace|speed|rate)\s+\w*\s*(chang|shift|increas|ris|rises|quicken|continu|resum)\w*/i,

  // Control gesture + device reaction in one breath
  /\b(press|presses|pressed|push|pushes|pushed|hit|hits|flip|flips|flipping)\s+.*?(button|switch|remote|lever).*?(pump|compressor|machine)\s+(springs?|kicks?|comes?|whirs?|hums?|roars?)\s+(to\s+life|on|alive)/i,
  /\b(button|switch|remote|lever).*?(pump|compressor|machine)\s+(springs?|kicks?|comes?|whirs?|hums?|roars?)\s+(to\s+life|on|alive)/i,
  /\b(flip|flips|flipped|flipping)\s+(a|the)\s+switch.*?(machine|pump|compressor)\s+(whirs?|kicks?|springs?|comes?|hums?)\s+(to\s+life|on)/i,

  // Air moving INTO a body — directional, so it can't fire on breath/deflation ("air rushed from
  // her lungs", "air hisses out") the way the old direction-blind patterns did.
  /\b(sends?|sending)\s+(more\s+)?(air|liquid|fluid)\s+(into|through)/i,
  /\b(pumps?|pumping)\s+(more\s+)?(air|liquid|fluid)\s+(into|through|in)\b/i,
  /\b(air|fluid)\s+surg(e|es|ing)\s+(into|through|inside)/i,
  /\b(air|fluid|liquid)\s+flow(s|ing)?\s+(into|through|inside)/i,
  /\bpulsing\s+(air|fluid|liquid)\s+(into|through)/i,
  /\b(air|liquid|fluid|gas|water)\s+(?:\w+\s+){0,2}(pumped|pumping|pushed|forced|forcing|flowing)\s+(into|through|inside)/i,
  /\b(force|forces|forced|forcing)\s+\w*\s*(air|liquid|fluid|gas|water)\s+(into|through)/i,
  /\b(air|gas)\s+(hiss|hisses|hissing)\s*(through|into)/i,
  /\bhiss(es|ing)?\s+through\s+\w*\s*(tube|tubing|hose|line|pipe)/i,
  /\b(tube|tubing|hose|pipe)\w*\s+(hiss|hisses|hissing|fills?|swells?)/i,

  // Inflation explicitly under way
  /\bair\s+to\s+begin\s+pump/i,
  /\binflation\s+(begins?|starts?|continues?|resumes?)/i,
  /\b(filling|inflation|pumping)\s+(process|sequence|cycle)\s+(begins?|starts?|continues?)/i,
  /\b(resume|resumes|resumed|resuming)\s+\w*\s*(pumping|inflation|filling)/i,
];

const PUMP_WEAK_PHRASES = [
  // Flow/pressure adjustments (no device named in the phrase itself)
  /\b(increase|increases|increased|increasing)\s+(?:\S+\s+){0,3}(flow|pressure|airflow)/i,
  /\b(adjust|adjusts|adjusted|adjusting)\s*.*?\s*(flow|dial|dials|setting|settings|pressure|knob|knobs|valve|control|lever)/i,
  /\b(turn|turns|turned|turning)\s+up\s+\w*\s*(flow|dial|pressure)/i,
  /\b(crank|cranks|cranked|cranking)\s+\w*\s*(up|higher|max|pressure|dial|flow|pump)/i,
  /\bpressure\s+(up\s+)?(to\s+)?(max|maximum|full|high)/i,
  /\bflow\s+(begins?|starts?|increases?|continues?)/i,
  /\b(start|starts|started|starting|restart|restarts|restarted|restarting)\s+(the\s+)?flow/i,
  /\bflow\s+of\s+(air|fluid|liquid|water)/i,
  /\b(air|liquid|fluid)\s+\w*\s*(flow|flowing|flows|pump|pumping|fill|filling|rush|rushing|surge|surging|hiss|hissing|pulsing|pulses)/i,
  /\bhiss(es|ing)?\s+(of\s+)?(air|gas)/i,
  /\b(air|liquid|fluid|gas|water)\s+(being|getting|is|was)\s+(pump|pumped|pushed|forced|sent)/i,

  // Control-hardware gestures — only pump-related when a device noun is nearby
  /\b(flip|flips|flipped|flipping|flick|flicks|flicked|flicking)\s+.*?\s*(switch|lever|dial|knob|control)/i,
  /\b(press|presses|pressed|pressing)\s+\w*\s*(button|remote)/i,
  /\b(push|pushes|pushed|pushing)\s+\w*\s*button/i,
  /\b(hit|hits|hitting)\s+\w*\s*button/i,
  /\b(flick|twist|turn|movement)\s+of\s+(her|his|their)\s+(wrist|hand).*?(turn|turns|flip|flips|adjust|adjusts|press|presses)/i,
  /\bwith\s+a\s+(quick|flick|twist|turn)\s+of\s+(her|his|their)\s+(wrist|hand)/i,
  /\b(turn|turns|turned|turning)\s+(it|the\s+dial|the\s+knob|the\s+valve)\s*(to|and)?\s*(start|begin|increase|restart)?/i,
  /\b(turn|turns|turned|turning|twist|twists|twisted|twisting|rotate|rotates|rotated|rotating)\s+the\s+(dial|knob|valve)/i,
  /\b(turn|turns|turned|turning)\s+(?:the\s+)?(?:pump|machine|compressor)\s+(dial|knob|valve|control)/i,
  /\b(turn|turns|turned|turning|twist|twists|twisted|twisting|rotate|rotates|rotated|rotating)\s*.*?\s*(dial|knob|valve|lever)/i,
  /\b(open|opens|opened|opening)\s+(the\s+)?(valve|release)/i,
  /\bwhir(s|ring)?\s+to\s+life/i,
  /\bhum(s|ming)?\s+to\s+life/i,

  // Inflation/filling verbs without a device in the phrase ("began to fill the room" must not fire)
  /\b(begin|begins|began|beginning)\s+(to\s+)?(inflate|fill|pump)\s+(the|her|his|their|\[)/i,
  /\b(start|starts|started|starting)\s+(to\s+)?(inflate|fill|pump)\s+(the|her|his|their|\[)/i,

  // Control panel / remote interactions
  /\bcontrol\s+panel\b.*\b(press|push|hit|flip|activate|adjust)/i,
  /\b(press|push|hit|flip|activate|adjust)\w*.*\bcontrol\s+panel/i,
  /\b(press|presses|pressed|push|pushes|pushed|click|clicks|clicked|tap|taps|tapped)\s+.*?\b(on\s+the\s+)?remote/i,
  /\b(use|uses|used|using|pick|picks|picked|grab|grabs|grabbed)\s+.*?\bremote/i,
  /\bremote.*?\b(press|push|click|tap|activate)/i,

  // Squeeze/bulb pump ("handle" removed — door handles; grasp/grab/grip patterns removed entirely,
  // grabbing hardware isn't operating it and "door handle"/"doorknob" fired [pump on])
  /\bsqueeze(s|d|ing)?\s+(the\s+)?(bulb|pump)\b/i,
  /\b(grip|grips|gripped|gripping)\s+.*?\bbulb\b/i,
  /\b(pump|squeeze)\s+bulb\b/i,
];
// DELETED outright (irredeemable false-positive sources, for the record):
//   /\bkicks\s+(on|in|into\s+life)/       — "her instincts kick in", "adrenaline kicks in"
//   /\broar(s|ing)?\s+like\s+a/           — "she roars like a lioness" (no device at all)
//   /\b(cycle|rhythm|pace)\s+(changes?…)/ — breathing/intimacy cadence ("their rhythm quickens")
//   /\b(merciless|relentless|steady|constant|rhythmic)\s+(rhythm|pace|pumping|cycle)/ — same
//   /\b(reach|hand|finger)…(dial|panel…)/ — reaching toward hardware is not operating it
//   /\b(grasp|grab|grip)…(handle|knob…)/  — "grabs the door handle", "grips the doorknob"

// Device nouns that make a WEAK gesture pump-plausible when they appear in the same or an
// adjacent sentence. Deliberately excludes bare "air"/"switch"/"button" (too generic).
const DEVICE_CONTEXT = /\b(pump|compressor|machine|motor|hose|tube|tubing|nozzle|valve|inflat\w+|airflow|air\s?line|gauge|psi)\b/i;

// Deflation / air-ESCAPING context — a weak air-activity match in a sentence like "air hisses
// from the open valve as her belly shrinks" is air going the WRONG WAY; never synthesize
// [pump on] from it. (Strong patterns are direction-locked to into/through and unaffected.)
const DEFLATION_CONTEXT = /\b(?:hiss\w*|rush\w*|flow\w*|leak\w*|escap\w*|seep\w*|whoosh\w*)\s+(?:out|from)\b|\bout\s+of\s+(?:her|his|their|your|the)\b|\bdeflat\w+|\bshrink\w+|\bempt(?:y|ies|ying|ied)\b|\breleas\w+\s+the\s+(?:air|pressure)\b/i;

// ON-path negators, checked against the MATCHED SENTENCE: "without starting the pump",
// "doesn't touch the dial", "stops short of flipping the switch" must not fire.
const PUMP_ON_NEGATORS = /\b(do\s*n['’]?t|does\s*n['’]?t|did\s*n['’]?t|wo\s*n['’]?t|will\s+not|ca\s*n['’]?t|cannot|could\s*n['’]?t|not\s+yet|never|without|refus\w+|stops?\s+short|instead\s+of|rather\s+than|declin\w+|resist\w*\s+the\s+urge)\b/i;

// Split a reply into sentences (newlines are always boundaries). Used to give the phrase
// matchers actual sentence context instead of scanning the whole reply as one keyword soup.
function splitIntoSentences(text) {
  return String(text || '').split(/(?<=[.!?…])\s+|\n+/).map(s => s.trim()).filter(Boolean);
}

// Phrases that indicate turning pump OFF (must contain "off" keyword)
const PUMP_OFF_PHRASES = [
  // Direct off commands
  /\b(turn|turns|turned|turning)\s+.*?\s*(pump|compressor|machine|motor)\s+off/i,
  /\b(turn|turns|turned|turning)\s+off\s+.*?\s*(pump|compressor|machine|motor)/i,
  /\b(shut|shuts|shutdown|shutting)\s+.*?\s*(down|off)\s+.*?\s*(pump|compressor|machine|motor)/i,
  /\b(stop|stops|stopped|stopping)\s+.*?\s*(pump|compressor|machine|motor)/i,
  /\b(disable|disables|disabled|disabling|deactivate|deactivates|deactivated|deactivating)\s+.*?\s*(pump|compressor|machine|motor)/i,

  // Control actions with "off"
  /\b(flip|flips|flipped|flipping)\s+.*?\s*(switch|lever)\s+off/i,
  /\b(flip|flips|flipped|flipping)\s+.*?\s*off.*?\s*(switch|lever)/i,
  /\b(press|presses|pressed|pressing|push|pushes|pushed|pushing)\s+.*?\s*off.*?\s*(button|switch)/i,
  /\b(press|presses|pressed|pressing|push|pushes|pushed|pushing)\s+.*?\s*(button|switch)\s+.*?\s*off/i,
  /\b(turn|turns|turned|turning)\s+.*?\s*(dial|knob|valve)\s+off/i,
  /\b(turn|turns|turned|turning)\s+.*?\s*off.*?\s*(dial|knob|valve)/i,

  // Kill/end/cease
  /\b(kill|kills|killed|killing|end|ends|ended|ending|cease|ceases|ceased|ceasing)\s+.*?\s*(pump|inflation|flow|pressure)/i,
  /\b(cut|cuts|cutting)\s+.*?\s*(power|pump|flow|pressure)/i,

  // Machine stopping
  /\b(pump|compressor|machine|motor)\s+.*?\s*(stop|stops|stopped|stopping|shut|shuts|wind|winds|power|powers)\s+(down|off)/i,
  /\b(pump|compressor|machine|motor)\s+.*?\s*(dies?|dying|sputters?|sputtering)/i,
];

// Negators that flip a "stop/shut off" phrase into a NON-event: "won't stop",
// "don't shut it off", "keep pumping without stopping", "never stops". Checked
// against the lead-in text before an OFF match so we don't kill a running pump.
const PUMP_OFF_NEGATORS = /\b(do\s*n['’]?t|does\s*n['’]?t|did\s*n['’]?t|wo\s*n['’]?t|will\s+not|ca\s*n['’]?t|cannot|could\s*n['’]?t|should\s*n['’]?t|never|without|keep|keeps|keeping|refus\w+|no\s+(?:intention|plan|sign)\s+of)\b/i;

// Hypothetical / imagined / recalled framing — pump narration here is NOT a real
// device action. Shared by both the ON and OFF reinforcement paths.
const HYPOTHETICAL_MARKERS = [
  /\b(imagine|imagines|imagining|picture|pictures|picturing|think\s+about|remember\s+when|describe|talk\s+about|discuss)\b/i,
  /\b(would|could|might|going\s+to|about\s+to)\s+(start|begin|stop|pump|inflate|shut|turn|cut|kill|end)/i,
  /\b(if\s+(I|we|you|she|he|they)\s+(were|was|could|did|had)|what\s+if)\b/i,
  /\b(mind\s+wanders?|images?\s+of|thoughts?\s+of|thinking\s+(about|of)|fantasiz(e|es|ing)|daydream(s|ing)?)\b/i,
  /\b(dream(s|ing|ed|t)?\s+(about|of)|recalls?\s|memor(y|ies)\s+of|vision(s)?\s+of)\b/i,
  /\b(wonders?\s+(what|how|if)|envision(s|ing)?)\b/i,
];

function isHypothetical(text) {
  return HYPOTHETICAL_MARKERS.some(m => m.test(text));
}

// Track active LLM device timers for auto-off
const llmDeviceTimers = new Map();

// Track active LLM-initiated cycles so they can be force-stopped on emergency
// stop / clearAllLlmTimers. Keyed by timerKey -> { deviceId, device }.
const llmActiveCycles = new Map();

/**
 * Parse device commands from text
 * @param {string} text - LLM output text
 * @returns {Array<{device: string, action: string, match: string, duration?: number}>}
 */
function parseDeviceCommands(text) {
  if (!text) return [];

  const commands = [];
  let match;

  // Reset regex state
  DEVICE_COMMAND_PATTERN.lastIndex = 0;

  // Parse standard on/off commands
  while ((match = DEVICE_COMMAND_PATTERN.exec(text)) !== null) {
    commands.push({
      device: match[1].toLowerCase(),  // pump, vibe, or tens
      action: match[2].toLowerCase(),  // on or off
      match: match[0]                  // full match for stripping
    });
  }

  // Reset regex state for pulse commands
  PULSE_COMMAND_PATTERN.lastIndex = 0;

  // Parse pulse commands [pump:pulse:#]
  while ((match = PULSE_COMMAND_PATTERN.exec(text)) !== null) {
    // Pulse mode is retired — a stray [pump:pulse:N] from the model is treated as a plain ON.
    commands.push({
      device: match[1].toLowerCase(),  // pump, vibe, or tens
      action: 'on',
      match: match[0]                  // full match for stripping
    });
  }

  // Reset regex state for timed commands
  TIMED_COMMAND_PATTERN.lastIndex = 0;

  // Parse timed commands [pump:timed:#]
  while ((match = TIMED_COMMAND_PATTERN.exec(text)) !== null) {
    const duration = parseInt(match[2], 10);
    // Reject non-positive / NaN durations explicitly. [pump:timed:0] must NOT
    // fall through to a full-duration default elsewhere via `0 || maxSeconds`.
    if (!Number.isFinite(duration) || duration <= 0) {
      log.warn(`Ignoring timed command with invalid duration: "${match[0]}"`);
      continue;
    }
    commands.push({
      device: match[1].toLowerCase(),  // pump, vibe, or tens
      action: 'timed',                 // timed action
      duration,                        // duration in seconds (validated > 0)
      match: match[0]                  // full match for stripping
    });
  }

  // Reset regex state for cycle commands
  CYCLE_COMMAND_PATTERN.lastIndex = 0;

  // Parse cycle commands [pump:cycle:duration:interval:cycles]
  while ((match = CYCLE_COMMAND_PATTERN.exec(text)) !== null) {
    const cycleDuration = parseInt(match[2], 10);
    const cycleInterval = parseInt(match[3], 10);
    const cycles = parseInt(match[4], 10);
    // Reject cycles whose ON duration is non-positive / NaN — a zero on-duration
    // is a meaningless (and potentially endlessly-looping) command.
    if (!Number.isFinite(cycleDuration) || cycleDuration <= 0) {
      log.warn(`Ignoring cycle command with invalid on-duration: "${match[0]}"`);
      continue;
    }
    commands.push({
      device: match[1].toLowerCase(),       // pump, vibe, or tens
      action: 'cycle',                      // cycle action
      cycleDuration,                        // on duration in seconds (validated > 0)
      cycleInterval,                        // off interval in seconds
      cycles,                               // number of cycles (0 = infinite)
      match: match[0]                       // full match for stripping
    });
  }

  // Debug: If no commands found but text contains device keywords, log for diagnosis
  if (commands.length === 0 && text.length > 0) {
    const lowerText = text.toLowerCase();
    if (lowerText.includes('[pump') || lowerText.includes('[vibe') || lowerText.includes('[tens')) {
      // Find the context around the bracket
      const bracketIndex = lowerText.search(/\[(pump|vibe|tens)/i);
      if (bracketIndex >= 0) {
        const context = text.substring(Math.max(0, bracketIndex - 5), Math.min(text.length, bracketIndex + 30));
        log.warn(`Near-miss device tag detected but not matched: "...${context}..."`);
        log.warn(`Check for formatting issues. Expected formats:`);
        log.warn(`  [pump on], [vibe off]`);
        log.warn(`  [pump:pulse:3] - 3 pulses`);
        log.warn(`  [pump:timed:30] - 30 seconds`);
        log.warn(`  [pump:cycle:5:10:3] - 5s on, 10s off, 3 cycles`);
      }
    }
  }

  return commands;
}

/**
 * Strip device commands from text for display
 * @param {string} text - Text containing device commands
 * @returns {string} - Text with commands removed
 */
function stripDeviceCommands(text) {
  if (!text) return text;

  // Reset regex lastIndex to ensure patterns work correctly
  DEVICE_COMMAND_PATTERN.lastIndex = 0;
  PULSE_COMMAND_PATTERN.lastIndex = 0;
  TIMED_COMMAND_PATTERN.lastIndex = 0;
  CYCLE_COMMAND_PATTERN.lastIndex = 0;
  MALFORMED_DEVICE_TAG_PATTERN.lastIndex = 0;

  return text
    .replace(DEVICE_COMMAND_PATTERN, '')
    .replace(PULSE_COMMAND_PATTERN, '')
    .replace(TIMED_COMMAND_PATTERN, '')
    .replace(CYCLE_COMMAND_PATTERN, '')
    // Strip any remaining pump/vibe/tens-shaped bracket fragment (malformed tags)
    // so partial/garbled command syntax never leaks into user-visible text.
    .replace(MALFORMED_DEVICE_TAG_PATTERN, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Find a device by type from the devices list
 * @param {Array} devices - List of registered devices
 * @param {string} deviceType - Type to find: 'pump', 'vibe', or 'tens'
 * @returns {Object|null} - Device object or null
 */
function findDeviceByType(devices, deviceType) {
  if (!devices || !Array.isArray(devices)) return null;

  // Map command names to device types
  const typeMap = {
    'pump': 'PUMP',
    'vibe': 'VIBE',
    'tens': 'TENS'
  };

  const targetType = typeMap[deviceType.toLowerCase()];
  if (!targetType) return null;

  // For PUMP, prefer the primary pump if set
  if (targetType === 'PUMP') {
    const primaryPump = devices.find(d => d.deviceType === 'PUMP' && d.isPrimaryPump);
    if (primaryPump) return primaryPump;
  }

  // Otherwise find first device of the type
  return devices.find(d => d.deviceType === targetType);
}

/**
 * Execute device commands parsed from LLM output
 * @param {Array} commands - Parsed commands from parseDeviceCommands
 * @param {Array} devices - List of registered devices
 * @param {Object} deviceService - DeviceService instance
 * @param {Object} options - Optional settings and sessionState for safety checks
 * @returns {Promise<Array>} - Results of each command execution
 */
// Simulated pump: when no pump is configured or the pump doesn't respond, the server's handler runs the
// capacity counter as if a pump were running (same duration / calibration), so the story keeps working.
let simulatedPumpHandler = null;
function setSimulatedPumpHandler(fn) { simulatedPumpHandler = typeof fn === 'function' ? fn : null; }

async function executeDeviceCommands(commands, devices, deviceService, options = {}) {
  const results = [];
  const { settings, sessionState, broadcast, characterLimits } = options;

  // Get max seconds for LLM device control — per-character limit is the hard ceiling
  // Pump durations use the RAW configured limits — the capacity multiplier only affects capacity
  // ACCRUAL (server.js handlePumpRuntime), never the physical on-time.
  const capacityModifier = settings?.globalCharacterControls?.autoCapacityMultiplier || sessionState?.capacityModifier || 1.0;
  const globalMaxSeconds = settings?.globalCharacterControls?.llmDeviceControlMaxSeconds || 30;
  const charMaxOn = (characterLimits?.llmMaxOnDuration ?? 5);
  // Checkpoint range LIMIT SWITCH (set by server.js refreshRangePumpGates) caps the ON duration when
  // set and lower — order: checkpoint → per-pump → global. Blank/null = does not apply.
  let maxSeconds = Math.min(globalMaxSeconds, charMaxOn);
  const rangeCapSecs = Number(sessionState?.rangePumpCapSecs);
  if (Number.isFinite(rangeCapSecs) && rangeCapSecs > 0) maxSeconds = Math.min(maxSeconds, rangeCapSecs);

  // Deduplicate: if same device has multiple commands, only execute the LAST one
  // This handles cases where LLM outputs both [pump on] and [pump off] in same message
  const deduped = new Map();
  for (const cmd of commands) {
    deduped.set(cmd.device, cmd);
  }
  const dedupedCommands = Array.from(deduped.values());

  if (dedupedCommands.length < commands.length) {
    log.info(`Deduplicated ${commands.length} commands to ${dedupedCommands.length} (keeping last command per device)`);
  }

  for (const cmd of dedupedCommands) {
    // Manual player pump (bulb / bike): the story's counted squeezes/strokes drive it — ignore tags.
    if (cmd.device === 'pump' && ['bulb', 'bike'].includes(sessionState?.sceneState?.player?.pumpDevice)) {
      log.info(`Ignoring ${cmd.match || '[pump]'} — the player's pump is a manual ${sessionState.sceneState.player.pumpDevice} (counted from the story)`);
      continue;
    }
    // Release Button pump lock: the pump stays on until the player presses the button — AI offs are ignored.
    if (cmd.device === 'pump' && cmd.action === 'off' && sessionState?.pumpLocked) {
      log.info('[PumpLock] ignoring AI [pump off] — the pump is locked on until the Release Button is pressed');
      results.push({ device: cmd.device, action: cmd.action, skipped: 'pump locked' });
      continue;
    }
    const device = findDeviceByType(devices, cmd.device);

    if (!device && cmd.device === 'pump' && simulatedPumpHandler) {
      // No pump configured → simulate the run (capacity still climbs).
      const minOnS = Number(settings?.globalCharacterControls?.llmDeviceControlMinSeconds) || 0;
      const secs = cmd.action === 'off' ? 0
        : (cmd.duration || ((minOnS > 0 && minOnS < maxSeconds) ? Math.round(minOnS + Math.random() * (maxSeconds - minOnS)) : maxSeconds));
      simulatedPumpHandler(cmd.action === 'off' ? 'off' : 'on', Math.min(secs, MAX_ON_SECONDS), 'no pump configured');
      results.push({ command: cmd, success: true, simulated: true });
      continue;
    }
    if (!device) {
      log.warn(`AI tried to control ${cmd.device} but no ${cmd.device.toUpperCase()} device is configured`);
      results.push({ command: cmd, success: false, error: `No ${cmd.device} device configured` });
      continue;
    }

    // Get the device identifier (ip for Kasa, deviceId for cloud devices)
    const deviceId = device.brand === 'govee' || device.brand === 'tuya' || device.brand === 'wyze'
      ? device.deviceId
      : device.ip;

    // Create a unique key for this device's timer
    const timerKey = `${cmd.device}-${deviceId}`;

    // Safety check: Block pump activation at 100% capacity (unless allowOverInflation is enabled)
    if ((cmd.action === 'on' || cmd.action === 'pulse' || cmd.action === 'timed' || cmd.action === 'cycle') && cmd.device === 'pump') {
      const allowOverInflation = settings?.globalCharacterControls?.allowOverInflation;
      const currentCapacity = sessionState?.capacity ?? 0;

      if (!allowOverInflation && currentCapacity >= 100) {
        log.warn(`AI pump command blocked by safety - capacity at ${currentCapacity}%`);
        if (broadcast) {
          broadcast('pump_safety_block', {
            reason: 'capacity_limit',
            capacity: currentCapacity,
            device: device.label || device.name || 'Pump',
            source: 'llm'
          });
        }
        results.push({ command: cmd, success: false, blocked: true, error: 'Capacity at maximum - pump blocked for safety' });
        continue;
      }
    }

    // Checkpoint range LIMIT SWITCH — minimum CHAT MESSAGES between pump-ONs (counts player + every
    // character/member bubble). A pump-on that arrives too soon is blocked; it never forces one on.
    if (cmd.action === 'on' && cmd.device === 'pump') {
      const cooldown = Number(sessionState?.rangePumpCooldownMsgs);
      const nowMsgs = sessionState?.chatHistory?.length || 0;
      const lastMsgs = Number(sessionState?.lastPumpOnMsgCount);
      if (Number.isFinite(cooldown) && cooldown > 0 && Number.isFinite(lastMsgs) && (nowMsgs - lastMsgs) < cooldown) {
        log.info(`AI pump-on blocked by range cooldown — ${nowMsgs - lastMsgs}/${cooldown} messages since last ON`);
        results.push({ command: cmd, success: false, blocked: true, error: `Pump cooldown: ${nowMsgs - lastMsgs}/${cooldown} msgs since last ON` });
        continue;
      }
    }

    // Auto-disable PULSE on cloud-gated devices (Tuya/Govee/Wyze): rapid on/off bursts blow through
    // their API rate limits. Downgrade to a single ON (with normal auto-off). Local devices pulse fine.
    if (cmd.action === 'pulse' && cmd.device === 'pump' && isCloudGatedDevice(device)) {
      log.warn(`[Pulse] auto-disabled on cloud device ${device.label || device.name || device.brand}: pulse x${cmd.pulses || '?'} → single on (avoids rate limiting)`);
      cmd.action = 'on';
      if (broadcast) {
        broadcast('ai_device_control', {
          device: cmd.device,
          action: 'pulse_downgraded',
          deviceName: device.label || device.name || cmd.device,
          reason: 'Pulse disabled on cloud device (rate limiting) — using single on'
        });
      }
    }

    try {
      let result;
      if (cmd.action === 'on') {
        // Optional variety: with a Min On Duration set (Settings → Devices → AI Pump Control), each
        // AI [pump on] runs a random length between min and the effective max, instead of always max.
        const minOn = Number(settings?.globalCharacterControls?.llmDeviceControlMinSeconds) || 0;
        const onDur = (minOn > 0 && minOn < maxSeconds) ? Math.round(minOn + Math.random() * (maxSeconds - minOn)) : maxSeconds;
        // Latched pumps run open-ended (count-up timer); everything else auto-offs, so tell
        // the frontend the duration up front and its pump timer counts DOWN.
        const willLatch = characterLimits?.latchPumpUntilOff === true && cmd.device === 'pump';
        const autoOffSeconds = Math.min(onDur, MAX_ON_SECONDS);
        result = await deviceService.turnOn(deviceId, device,
          willLatch ? null : { untilType: 'timer', untilValue: autoOffSeconds });
        // Stamp the message count of this pump-ON so the range cooldown can measure the gap.
        if (cmd.device === 'pump' && sessionState) sessionState.lastPumpOnMsgCount = sessionState.chatHistory?.length || 0;

        // Clear any existing timer for this device
        if (llmDeviceTimers.has(timerKey)) {
          clearTimeout(llmDeviceTimers.get(timerKey));
          log.info(`Cleared existing auto-off timer for ${cmd.device}`);
        }

        // Latched-pump mode (per-char latchPumpUntilOff): the pump STAYS ON until an explicit
        // [pump off] — no auto-off timer, no time limit. Set the [PlayerIsInflating] flag so the
        // reply loop re-asserts it every turn. Capacity/pop ceiling watchdog still applies.
        if (characterLimits?.latchPumpUntilOff === true && cmd.device === 'pump') {
          if (sessionState) sessionState.playerIsInflating = true;
          log.info(`AI LATCHED pump ON ${device.label || device.name || cmd.device} — stays on until [pump off] (no auto-off)`);
        } else {
        // Final absolute safety clamp — never schedule auto-off beyond MAX_ON_SECONDS
        const onSeconds = Math.min(onDur, MAX_ON_SECONDS);
        log.info(`AI turned ON ${device.label || device.name || cmd.device} (auto-off in ${onSeconds}s)`);

        // Set auto-off timer
        const timer = setTimeout(async () => {
          try {
            await deviceService.turnOff(deviceId, device);
            log.info(`AI auto-off: turned OFF ${device.label || device.name || cmd.device} after ${onSeconds}s`);
            llmDeviceTimers.delete(timerKey);

            // Inject context into chat history so LLM believes they turned it off
            if (options.injectContext) {
              options.injectContext(`[pump off]`);
            }

            if (broadcast) {
              broadcast('ai_device_control', {
                device: cmd.device,
                action: 'off',
                deviceName: device.label || device.name || cmd.device,
                autoOff: true,
                reason: `Auto-off after ${onSeconds}s`
              });
            }
          } catch (err) {
            log.error(`AI auto-off failed for ${cmd.device}:`, err.message);
          }
        }, onSeconds * 1000);

        llmDeviceTimers.set(timerKey, timer);
        }

      } else if (cmd.action === 'pulse') {
        // Pulse mode: quick on/off bursts
        const rawPulses = cmd.pulses || settings?.globalCharacterControls?.llmDeviceControlPulses || 3;
        const pulses = Math.min(rawPulses, characterLimits?.llmMaxPulseRepetitions ?? 5);

        // Clear any existing timer for this device
        if (llmDeviceTimers.has(timerKey)) {
          clearTimeout(llmDeviceTimers.get(timerKey));
          log.info(`Cleared existing timer for ${cmd.device}`);
        }

        result = await deviceService.pulsePump(deviceId, pulses, device);
        log.info(`AI PULSE ${device.label || device.name || cmd.device} x${pulses}`);

        if (broadcast) {
          broadcast('ai_device_control', {
            device: cmd.device,
            action: 'pulse',
            pulses: pulses,
            deviceName: device.label || device.name || cmd.device
          });
        }

      } else if (cmd.action === 'timed') {
        // Timed mode: run for X seconds then auto-off
        // cmd.duration is validated > 0 at parse time; fall back to maxSeconds only
        // when no duration was supplied. Clamp against the character limit, the
        // global max, AND the absolute MAX_ON_SECONDS ceiling.
        const rawDuration = cmd.duration || maxSeconds;
        const duration = Math.min(
          rawDuration,
          (characterLimits?.llmMaxTimedDuration ?? 10),
          globalMaxSeconds,
          MAX_ON_SECONDS
        );

        result = await deviceService.turnOn(deviceId, device, { untilType: 'timer', untilValue: duration });
        log.info(`AI TIMED ${device.label || device.name || cmd.device} for ${duration}s`);

        // Clear any existing timer for this device
        if (llmDeviceTimers.has(timerKey)) {
          clearTimeout(llmDeviceTimers.get(timerKey));
          log.info(`Cleared existing timer for ${cmd.device}`);
        }

        // Set timed auto-off timer
        const timer = setTimeout(async () => {
          try {
            await deviceService.turnOff(deviceId, device);
            log.info(`AI timed complete: turned OFF ${device.label || device.name || cmd.device} after ${duration}s`);
            llmDeviceTimers.delete(timerKey);

            // Inject context into chat history so the model knows the pump is off
            if (options.injectContext) {
              options.injectContext(`[pump off]`);
            }

            if (broadcast) {
              broadcast('ai_device_control', {
                device: cmd.device,
                action: 'off',
                deviceName: device.label || device.name || cmd.device,
                autoOff: true,
                reason: `Timed mode complete after ${duration}s`
              });
            }
          } catch (err) {
            log.error(`AI timed auto-off failed for ${cmd.device}:`, err.message);
          }
        }, duration * 1000);

        llmDeviceTimers.set(timerKey, timer);

        if (broadcast) {
          broadcast('ai_device_control', {
            device: cmd.device,
            action: 'timed',
            duration: duration,
            deviceName: device.label || device.name || cmd.device
          });
        }

      } else if (cmd.action === 'cycle') {
        // Cycle mode: repeated on/off cycles
        const charMaxCycleOn = characterLimits?.llmMaxCycleOnDuration ?? 2;
        const cycleDuration = Math.min(cmd.cycleDuration || 5, charMaxCycleOn, MAX_ON_SECONDS);
        // Clamp the off-interval to a sane range [1, reasonableMax]. A zero/NaN/negative
        // interval would mean no off-time between cycles; an absurd value would stall.
        const CYCLE_INTERVAL_MAX = 600; // 10 minutes off between cycles is plenty
        const rawInterval = cmd.cycleInterval || 10;
        const cycleInterval = Math.max(1, Math.min(rawInterval, CYCLE_INTERVAL_MAX));
        const charMaxCycleReps = characterLimits?.llmMaxCycleRepetitions ?? 2;
        const rawCycles = cmd.cycles || 0; // 0 = infinite
        const cycles = (rawCycles === 0 || rawCycles > charMaxCycleReps) ? charMaxCycleReps : rawCycles;

        // Clear any existing timer/cycle for this device
        if (llmDeviceTimers.has(timerKey)) {
          clearTimeout(llmDeviceTimers.get(timerKey));
          log.info(`Cleared existing timer for ${cmd.device}`);
        }

        // Stop any existing cycle
        await deviceService.stopCycle(deviceId, device);

        result = await deviceService.startCycle(deviceId, {
          duration: cycleDuration,
          interval: cycleInterval,
          cycles: cycles,
          repeat: cycles === 0
        }, device);

        // Track this active cycle so emergency stop / clearAllLlmTimers can halt it.
        llmActiveCycles.set(timerKey, { deviceId, device });

        // Worst-case total-runtime backstop: even if the underlying cycle engine
        // never reports completion, force OFF and stop the cycle after the maximum
        // possible runtime. Capped at MAX_ON_SECONDS.
        const cycleCount = cycles > 0 ? cycles : charMaxCycleReps;
        const worstCaseSeconds = Math.min(
          (cycleDuration + cycleInterval) * cycleCount + cycleDuration,
          MAX_ON_SECONDS
        );
        const backstop = setTimeout(async () => {
          try {
            await deviceService.stopCycle(deviceId, device);
            await deviceService.turnOff(deviceId, device);
            log.warn(`AI cycle backstop: force-stopped ${device.label || device.name || cmd.device} after ${worstCaseSeconds}s`);
          } catch (err) {
            log.error(`AI cycle backstop failed for ${cmd.device}:`, err.message);
          }
          llmDeviceTimers.delete(timerKey);
          llmActiveCycles.delete(timerKey);

          // Inject context so the model knows the pump is off
          if (options.injectContext) {
            options.injectContext(`[pump off]`);
          }
          if (broadcast) {
            broadcast('ai_device_control', {
              device: cmd.device,
              action: 'off',
              deviceName: device.label || device.name || cmd.device,
              autoOff: true,
              reason: `Cycle backstop after ${worstCaseSeconds}s`
            });
          }
        }, worstCaseSeconds * 1000);

        llmDeviceTimers.set(timerKey, backstop);

        log.info(`AI CYCLE ${device.label || device.name || cmd.device}: ${cycleDuration}s on, ${cycleInterval}s off, ${cycles || '∞'} cycles (backstop ${worstCaseSeconds}s)`);

        if (broadcast) {
          broadcast('ai_device_control', {
            device: cmd.device,
            action: 'cycle',
            cycleDuration,
            cycleInterval,
            cycles,
            deviceName: device.label || device.name || cmd.device
          });
        }

      } else {
        // Manual off command - clear any pending auto-off timer
        if (llmDeviceTimers.has(timerKey)) {
          clearTimeout(llmDeviceTimers.get(timerKey));
          llmDeviceTimers.delete(timerKey);
          log.info(`Cleared auto-off timer for ${cmd.device} due to manual off`);
        }

        // Release latched-pump mode — [pump off] ends continuous inflation.
        if (cmd.device === 'pump' && sessionState) sessionState.playerIsInflating = false;

        // Stop any active cycle for this device on manual off
        if (llmActiveCycles.has(timerKey)) {
          await deviceService.stopCycle(deviceId, device);
          llmActiveCycles.delete(timerKey);
          log.info(`Stopped active cycle for ${cmd.device} due to manual off`);
        }

        result = await deviceService.turnOff(deviceId, device);
        log.info(`AI turned OFF ${device.label || device.name || cmd.device}`);
      }

      results.push({ command: cmd, success: !result.error, result, device });
      // Pump didn't respond (unplugged / offline) → simulate the run instead.
      if (result?.error && cmd.device === 'pump' && cmd.action !== 'off' && simulatedPumpHandler) {
        simulatedPumpHandler('on', Math.min(cmd.duration || maxSeconds, MAX_ON_SECONDS), 'pump not reachable');
      }
    } catch (error) {
      log.error(`AI device control failed for ${cmd.device}:`, error.message);
      results.push({ command: cmd, success: false, error: error.message });
      if (cmd.device === 'pump' && cmd.action !== 'off' && simulatedPumpHandler) {
        simulatedPumpHandler('on', Math.min(cmd.duration || maxSeconds, MAX_ON_SECONDS), 'pump not reachable');
      }
    }
  }

  return results;
}

/**
 * Clear all LLM device timers (e.g., on emergency stop) and stop any active
 * LLM-initiated cycles.
 * @param {Object} [deviceService] - DeviceService used to stop active cycles.
 *   When omitted, cycle tracking is still cleared but the underlying cycle is
 *   not actively stopped (callers that can shut devices off should pass it).
 */
function clearAllLlmTimers(deviceService) {
  for (const [key, timer] of llmDeviceTimers.entries()) {
    clearTimeout(timer);
    log.info(`Cleared LLM device timer: ${key}`);
  }
  llmDeviceTimers.clear();

  // Stop any active cycles. stopCycle is best-effort and non-blocking.
  for (const [key, info] of llmActiveCycles.entries()) {
    if (deviceService && typeof deviceService.stopCycle === 'function') {
      Promise.resolve(deviceService.stopCycle(info.deviceId, info.device))
        .catch((err) => log.error(`Failed to stop LLM cycle ${key}:`, err.message));
    }
    log.info(`Cleared LLM active cycle: ${key}`);
  }
  llmActiveCycles.clear();
}

/**
 * Detect if text contains phrases suggesting pump activity
 * @param {string} text - Text to analyze
 * @returns {{detected: boolean, matchedPhrase: string|null}}
 */
function detectPumpActivityPhrases(text) {
  if (!text) return { detected: false, matchedPhrase: null, sentence: null };

  // SENTENCE-SCOPED, TWO-TIER matching. The old version ran every regex against the whole
  // reply, so (a) `.*?` patterns matched across sentence boundaries ("She adjusts her hair.
  // Careful control of…" → "adjust … control" → phantom [pump on]) and (b) one hypothetical
  // marker ANYWHERE ("she imagines…") vetoed a real activation in a different sentence.
  const sentences = splitIntoSentences(text);
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (isHypothetical(s)) continue;      // scoped to THIS sentence only
    if (PUMP_ON_NEGATORS.test(s)) continue; // "without starting the pump", "doesn't touch the dial"

    // Strong phrases carry their own device/direction context — fire on their own.
    for (const pattern of PUMP_STRONG_PHRASES) {
      const m = s.match(pattern);
      if (m) return { detected: true, matchedPhrase: m[0], sentence: s };
    }

    // Weak phrases (control-hardware gestures) need a device noun in this or an adjacent
    // sentence — "flips the switch" only counts near a pump, not near a light switch.
    const neighborhood = `${sentences[i - 1] || ''} ${s} ${sentences[i + 1] || ''}`;
    if (!DEVICE_CONTEXT.test(neighborhood)) continue;
    if (DEFLATION_CONTEXT.test(s)) continue; // air going OUT is not an activation
    for (const pattern of PUMP_WEAK_PHRASES) {
      const m = s.match(pattern);
      if (m) return { detected: true, matchedPhrase: m[0], sentence: s };
    }
  }

  return { detected: false, matchedPhrase: null, sentence: null };
}

/**
 * Check if any pump device is currently running
 * @param {Object} sessionState - Session state with executionHistory
 * @param {Array} devices - List of registered devices
 * @returns {boolean}
 */
function isPumpCurrentlyRunning(sessionState, devices) {
  if (!sessionState?.executionHistory?.deviceActions) return false;
  if (!devices || !Array.isArray(devices)) return false;

  // Get all pump devices
  const pumpDevices = devices.filter(d => d.deviceType === 'PUMP');

  for (const pump of pumpDevices) {
    // Construct the state key the same way event-engine does
    const deviceId = pump.brand === 'govee' || pump.brand === 'tuya' || pump.brand === 'wyze'
      ? pump.deviceId
      : pump.ip;
    const stateKey = `${deviceId}-PUMP`;

    const deviceState = sessionState.executionHistory.deviceActions[stateKey];
    if (deviceState && (deviceState.state === 'on' || deviceState.cycling)) {
      return true;
    }
  }

  return false;
}

/**
 * Check if text already contains a [pump on] or [pump:pulse:#] tag
 * @param {string} text - Text to check
 * @returns {boolean}
 */
function hasPumpOnTag(text) {
  if (!text) return false;
  return /\[\s*pump\s+(on|off)\s*\]/i.test(text)
    || /\[\s*pump:pulse:\d+\s*\]/i.test(text)
    || /\[\s*pump:timed:\d+\s*\]/i.test(text)
    || /\[\s*pump:cycle:\d+:\d+:\d+\s*\]/i.test(text);
}

/**
 * Patterns that specifically indicate pulsing/rhythmic pump activity
 */
const PULSE_SPECIFIC_PHRASES = [
  // Direct pulse references
  /\bpulse(s|d)?\b/i,
  /\bpulsing\b/i,
  /\bpulsat(e|es|ing)\b/i,

  // Pulse + substance
  /\bpulse(s|ing|d)?\s+(of\s+)?(air|fluid|liquid|pressure)/i,
  /\b(air|fluid|pressure)\s+puls(e|es|ing|ed)/i,

  // Rhythmic/burst patterns
  /\bpulsing\s+(flow|rhythm|stream|sensation)/i,
  /\b(short|brief|quick)\s+(burst|pulse|pump)/i,
  /\bburst(s)?\s+(of\s+)?(air|fluid|pressure)/i,
  /\b(rhythmic|pulsing|pulsating)\s+(burst|pump|flow|waves?)/i,

  // Throbbing (similar to pulsing)
  /\bthrob(s|bing|bed)?\b/i,
  /\b(air|fluid|pressure)\s+throb/i,

  // Pulsing vibration/sensation
  /\bpulsing\s+vibration/i,
  /\bpulsating\s+vibration/i,
  /\b(low|deep|steady)\s*,?\s*pulsing/i,

  // Wave patterns (rhythmic like pulses)
  /\bwaves?\s+of\s+(air|pressure|fluid|sensation)/i,
  /\b(air|pressure)\s+waves?\b/i,

  // Beat patterns
  /\b(steady|rhythmic|regular)\s+beat/i,
  /\bbeat(s|ing)?\s+of\s+(air|pressure)/i,

  // Interval/rhythm references
  /\b(each|every|another|the\s+next)\s+(pulse|burst|wave|beat)/i,
  /\bpulse\s+after\s+pulse/i,
  /\b(steady|slow|quick|fast|random|erratic|irregular)\s+pulses?/i,
  /\bin\s+(pulses|bursts|waves)/i,

  // Random/erratic patterns
  /\brandom\s+pulse/i,
  /\berratic\s*(,|\s)?\s*(pulsing|rhythm|pattern|pumping)/i,
  /\b(rhythm|pattern)\s+(becoming|turns?|goes?)\s+(erratic|random|irregular)/i,
  /\birregular\s+(pulse|burst|rhythm|pattern)/i,

  // Squeeze patterns (manual pump / bulb pump)
  /\bsqueeze(s|d)?\b/i,
  /\bsqueezing\b/i,
  /\bsqueeze\s+interval/i,
  /\b(steady|rhythmic|slow|quick)\s+squeeze/i,
  /\bgrip.*\bbulb\b/i,
  /\b(pump|squeeze)\s+bulb\b/i
];

/**
 * Check if text contains pulse-specific phrases
 * @param {string} text - Text to check
 * @returns {boolean}
 */
function containsPulsePhrase(text) {
  if (!text) return false;
  for (const pattern of PULSE_SPECIFIC_PHRASES) {
    if (pattern.test(text)) return true;
  }
  return false;
}

/**
 * Reinforce LLM device control by detecting pump-related phrases.
 *
 * SAFETY: This function must NEVER synthesize a real pump-ACTIVATION command
 * (e.g. [pump on], [pump:pulse:#], [pump:timed:#], [pump:cycle:...]) purely from
 * narrative prose. Real device-ON commands are only issued when the model itself
 * emits an explicit [pump ...] tag (handled by parseDeviceCommands). Prose-based
 * ON synthesis is dangerous (it can spuriously start a physical pump from loose
 * narration) and is therefore gated behind an explicit opt-in flag,
 * settings.globalCharacterControls.allowProseReinforcement, which defaults to OFF.
 *
 * OFF reinforcement (auto-appending [pump off] when the model narrates stopping
 * the pump) is fail-safe and remains always-available.
 *
 * @param {string} text - LLM output text
 * @param {Array} devices - List of registered devices
 * @param {Object} sessionState - Session state
 * @param {Object} settings - App settings (to check if LLM device control is enabled)
 * @param {Object} characterLimits - Per-character device control limits (optional)
 * @returns {{text: string, reinforced: boolean, matchedPhrase: string|null, isPulse?: boolean, isOff?: boolean, mode?: string}}
 */
function reinforcePumpControl(text, devices, sessionState, settings, characterLimits) {
  // Only reinforce if LLM device control is enabled — globally AND for this card (the per-story
  // "AI Pump Control" tickbox rides characterLimits.llmDeviceAccessOff; audit H1).
  if (!settings?.globalCharacterControls?.allowLlmDeviceControl || characterLimits?.llmDeviceAccessOff === true) {
    return { text, reinforced: false, matchedPhrase: null, isPulse: false };
  }

  // Manual pump mode (bulb/bike): don't auto-append [pump on] — there's no electric device to drive.
  if (sessionState?.pumpType && sessionState.pumpType !== 'electric') {
    return { text, reinforced: false, matchedPhrase: null, isPulse: false };
  }

  // Pre-inflation gate: don't reinforce pump-ON commands if gate is not met
  if (sessionState && !sessionState.preInflationGateMet) {
    log.info('[Pre-Inflation Gate] Skipping pump reinforcement — gate not met');
    return { text, reinforced: false, matchedPhrase: null, isPulse: false };
  }

  // Gated intro (and post-intro opt-out): don't reinforce pump prose into [pump on].
  if (sessionState && (sessionState.introActive || sessionState.prosePumpGuidanceOff)) {
    return { text, reinforced: false, matchedPhrase: null, isPulse: false };
  }

  // Check if text already has a real [pump ...] tag the model emitted itself.
  if (hasPumpOnTag(text)) {
    log.info('[Reinforce] Text already contains pump tag - no reinforcement needed');
    return { text, reinforced: false, matchedPhrase: null, isPulse: false };
  }

  // Check for OFF phrases first. OFF reinforcement is fail-safe, but it must not
  // fire on negated ("won't stop"), hypothetical ("imagine shutting it off"), or
  // cross-clause false matches — those spuriously kill a running pump.
  // SENTENCE-SCOPED: the old whole-text hypothetical check meant one "she imagines…"
  // ANYWHERE blocked a real kill-switch in another sentence — the UNSAFE direction
  // (pump kept running). Each sentence is now judged on its own.
  for (const offSentence of splitIntoSentences(text)) {
    if (isHypothetical(offSentence)) continue;
    for (const pattern of PUMP_OFF_PHRASES) {
      pattern.lastIndex = 0;
      const match = offSentence.match(pattern);
      if (!match) continue;

      // The OFF verb and the device can sit far apart with the loose `.*?`
      // patterns; ignore matches that span a sentence boundary (multi-sentence lines).
      if (/[.!?]/.test(match[0])) {
        log.info(`[Reinforce] OFF match spans a sentence — ignoring: "${match[0]}"`);
        continue;
      }

      // Negation right before the match ("she won't stop the pump") = keep running.
      const leadIn = offSentence.slice(Math.max(0, match.index - 28), match.index);
      if (PUMP_OFF_NEGATORS.test(leadIn + ' ' + match[0])) {
        log.info(`[Reinforce] OFF phrase is negated — ignoring: "${(leadIn + match[0]).trim()}"`);
        continue;
      }

      log.info(`[Reinforce] Detected OFF phrase: "${match[0]}" - auto-appending [pump off]`);
      const reinforcedText = text.trimEnd() + ' [pump off]';
      return { text: reinforcedText, reinforced: true, matchedPhrase: match[0], isOff: true };
    }
  }

  // SAFETY GATE: prose-based pump-ACTIVATION synthesis is OFF by default.
  // We never fabricate a real device-ON command from narrative prose unless the
  // operator has explicitly opted in. This preserves the legacy behavior for
  // users who want it, without making it the dangerous default.
  if (!settings?.globalCharacterControls?.allowProseReinforcement) {
    return { text, reinforced: false, matchedPhrase: null, isPulse: false };
  }

  // Detect pump activity phrases (opt-in prose reinforcement path only).
  // Sentence-scoped: hypothetical / negation checks happen INSIDE the detector against
  // the matched sentence — a "she imagines…" elsewhere in the reply no longer vetoes a
  // real activation, and a real activation no longer fires off a keyword in an unrelated clause.
  const { detected, matchedPhrase, sentence } = detectPumpActivityPhrases(text);

  if (detected) {
    // NOTE: we intentionally do NOT suppress on "descriptive" body-state phrases
    // (belly fills with air, swells larger, etc.). Reaching this point already
    // REQUIRES a pump-ACTIVATION phrase in a non-hypothetical, non-negated sentence —
    // pure passive description never matches. In an inflation pump context an
    // active fill IS the pump working, so we let the activation stand.

    // Mode is DETERMINISTIC: plain [pump on] (auto-off + the limit switches cap it), or a
    // small capped pulse when the MATCHED SENTENCE itself reads as pulsing. The old logic
    // rolled RANDOM pulse(20-30)/cycle/timed modes, which amplified any false positive into
    // a long multi-burst run. A synthesized command should be the mildest thing the prose supports.
    // Pulse mode is retired: narrated pumping always reinforces as a plain [pump on].
    const tag = '[pump on]';
    const mode = 'on';

    log.info(`[Reinforce] Detected pump activity: "${matchedPhrase}" in sentence: "${(sentence || '').slice(0, 100)}" — using ${mode} mode: ${tag}`);
    const reinforcedText = text.trimEnd() + ` ${tag}`;
    return { text: reinforcedText, reinforced: true, matchedPhrase, mode };
  }

  return { text, reinforced: false, matchedPhrase: null, isPulse: false };
}

/**
 * Process LLM output - parse commands, execute them, return cleaned text
 * @param {string} text - Raw LLM output
 * @param {Array} devices - List of registered devices
 * @param {Object} deviceService - DeviceService instance
 * @param {Object} options - Optional settings and sessionState for safety checks
 * @returns {Promise<{text: string, commands: Array, results: Array}>}
 */
async function processLlmOutput(text, devices, deviceService, options = {}) {
  log.info(`Processing text for device commands (${text?.length || 0} chars): "${text?.substring(0, 100)}..."`);

  // ---- Custom Device tags — handled FIRST and independently of the pump machinery. These drive
  // generic appliances (lamps/fans/etc.), so the pump-specific gates (pre-inflation, manual pump
  // mode) do NOT apply; the master "AI Pump Control" switch still gates ON/timed (OFF always runs
  // as a safety). Tags are stripped from the display text on every return path below. ----
  if (text && CUSTOM_DEVICE_PATTERN.test(text)) {
    CUSTOM_DEVICE_PATTERN.lastIndex = 0;
    const llmControlOff = !options.settings?.globalCharacterControls?.allowLlmDeviceControl;
    let m;
    while ((m = CUSTOM_DEVICE_PATTERN.exec(text)) !== null) {
      const cmd = { name: m[1].trim(), action: m[2].toLowerCase(), duration: m[3] ? parseInt(m[3], 10) : undefined };
      if (llmControlOff && cmd.action !== 'off') { log.info(`[CustomDevice] BLOCKED "${cmd.name}" ${cmd.action} — AI device control OFF`); continue; }
      if (!customDeviceHook) { log.warn('[CustomDevice] no hook registered — tag ignored'); continue; }
      Promise.resolve(customDeviceHook(cmd)).catch(e => log.error(`[CustomDevice] "${cmd.name}" ${cmd.action} failed:`, e?.message || e));
    }
    text = text.replace(CUSTOM_DEVICE_PATTERN, '').replace(CUSTOM_DEVICE_MALFORMED, '');
  } else if (text) {
    CUSTOM_DEVICE_PATTERN.lastIndex = 0;
    text = text.replace(CUSTOM_DEVICE_MALFORMED, ''); // broken fragments never reach the player
  }

  const commands = parseDeviceCommands(text);
  log.info(`Parsed ${commands.length} command(s):`, commands);

  if (commands.length === 0) {
    return { text, commands: [], results: [] };
  }

  log.info(`Found ${commands.length} device command(s) in LLM output`);

  const { characterLimits, settings, sessionState } = options;

  // Pre-inflation gate: block pump-ON commands if gate is not met
  if (sessionState && !sessionState.preInflationGateMet) {
    const blocked = commands.filter(c => c.action !== 'off');
    if (blocked.length > 0) {
      log.info(`[Pre-Inflation Gate] BLOCKED ${blocked.length} pump command(s) — gate not met (capacity still 0%)`);
      // Only allow OFF commands through, strip everything else
      const offOnly = commands.filter(c => c.action === 'off');
      if (offOnly.length === 0) {
        return { text: stripDeviceCommands(text), commands: [], results: [] };
      }
      commands.length = 0;
      commands.push(...offOnly);
    }
  }

  // Master switch: if "AI Pump Control" is OFF, the model must not actuate anything. Manual pump mode:
  // the session pump is a bulb/bike (not electrically driven), so an electric device must NOT be
  // turned on either. Both strip pump-ON commands (OFF is always allowed through as a safety).
  // Global master switch OR the card's own "AI Pump Control" tickbox (per-story; explicit false
  // blocks, undefined inherits — audit H1) turns model-driven actuation off.
  const deviceControlOff = !settings?.globalCharacterControls?.allowLlmDeviceControl || characterLimits?.llmDeviceAccessOff === true;
  const manualPumpMode = !!(sessionState?.pumpType && sessionState.pumpType !== 'electric');
  if (deviceControlOff || manualPumpMode) {
    const offOnly = commands.filter(c => c.action === 'off');
    const blockedCount = commands.length - offOnly.length;
    if (blockedCount > 0) {
      log.info(`[Gate] BLOCKED ${blockedCount} pump command(s) — ${deviceControlOff ? 'AI device control OFF' : 'manual pump mode'}`);
    }
    if (offOnly.length === 0) {
      return { text: stripDeviceCommands(text), commands: [], results: [] };
    }
    commands.length = 0;
    commands.push(...offOnly);
  }

  // Hard-clamp all parsed command values against per-character limits (defense-in-depth)
  // This catches disobedient LLM tags before they reach executeDeviceCommands
  // Safe defaults (not Infinity) ensure limits always apply even if characterLimits is null
  const capacityModifier = settings?.globalCharacterControls?.autoCapacityMultiplier || sessionState?.capacityModifier || 1.0;
  const globalMaxSeconds = settings?.globalCharacterControls?.llmDeviceControlMaxSeconds || 30;
  // Durations use RAW configured limits; the capacity multiplier only scales capacity accrual.
  const limMaxOn = (characterLimits?.llmMaxOnDuration ?? 5);
  const limMaxPulse = characterLimits?.llmMaxPulseRepetitions ?? 5;
  const limMaxTimed = (characterLimits?.llmMaxTimedDuration ?? 10);
  const limMaxCycleOn = (characterLimits?.llmMaxCycleOnDuration ?? 2);
  const limMaxCycleReps = characterLimits?.llmMaxCycleRepetitions ?? 2;
  if (capacityModifier !== 1.0) {
    // Durations use the RAW configured limits (v6.6.4); the capacity multiplier only scales capacity
    // accrual, NOT on-times. Log accordingly so a pump-safety audit from logs isn't misled.
    log.info(`[Clamp] Duration limits (raw, unaffected by capacity modifier ${capacityModifier}x): maxOn=${limMaxOn}s, maxTimed=${limMaxTimed}s, maxCycleOn=${limMaxCycleOn}s`);
  }

  for (const cmd of commands) {
    if (cmd.action === 'on') {
      // Nothing to clamp on the command itself — maxSeconds handles the auto-off timer
      log.info(`[Clamp] ON command: auto-off will fire at ${Math.min(globalMaxSeconds, limMaxOn)}s`);
    } else if (cmd.action === 'pulse' && cmd.pulses) {
      const max = Math.min(limMaxPulse, 50);
      if (cmd.pulses > max) {
        log.info(`[Clamp] Pulse count ${cmd.pulses} -> ${max} (character limit)`);
        cmd.pulses = max;
      }
    } else if (cmd.action === 'timed' && cmd.duration) {
      const max = Math.min(limMaxTimed, globalMaxSeconds);
      if (cmd.duration > max) {
        log.info(`[Clamp] Timed duration ${cmd.duration}s -> ${max}s (character limit)`);
        cmd.duration = max;
      }
    } else if (cmd.action === 'cycle') {
      if (cmd.cycleDuration && cmd.cycleDuration > limMaxCycleOn) {
        log.info(`[Clamp] Cycle ON duration ${cmd.cycleDuration}s -> ${limMaxCycleOn}s (character limit)`);
        cmd.cycleDuration = limMaxCycleOn;
      }
      if (cmd.cycles === 0 || cmd.cycles > limMaxCycleReps) {
        log.info(`[Clamp] Cycle repetitions ${cmd.cycles} -> ${limMaxCycleReps} (character limit)`);
        cmd.cycles = limMaxCycleReps;
      }
    }
  }

  // Execute commands (with safety checks if options provided)
  const results = await executeDeviceCommands(commands, devices, deviceService, options);

  // Strip commands from display text (always strip, even if blocked)
  const cleanedText = stripDeviceCommands(text);

  return { text: cleanedText, commands, results };
}

module.exports = {
  setSimulatedPumpHandler,
  parseDeviceCommands,
  stripDeviceCommands,
  setCustomDeviceHook,
  findDeviceByType,
  executeDeviceCommands,
  processLlmOutput,
  clearAllLlmTimers,
  detectPumpActivityPhrases,
  isPumpCurrentlyRunning,
  hasPumpOnTag,
  containsPulsePhrase,
  reinforcePumpControl
};
