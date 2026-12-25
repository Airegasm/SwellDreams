#!/usr/bin/env node
/**
 * Installs the ready-made scenario rule sets (Rule Library) and the props they use (World items)
 * into a RUNNING SwellDreams, through its API:   node backend/scripts/seed-rule-sets.js
 *
 * Safe to run again: rules and items that already exist (same id) are left as they are, so your edits
 * survive. --force rewrites this script's own rules. Nothing here touches a real pump or device, or
 * changes capacity — every rule only directs the story or puts a prop in play.
 */
const BASE = process.env.SWELL_URL || 'http://127.0.0.1:8889';
const FORCE = process.argv.includes('--force');

// ------------------------------------------------------------------------------------------ props
const T = (id, name, slots, burstPoints, description, usage, rounds, endText) => ({
  id, name, attachTo: { slots, items: [] }, burstPoints, description, usage, roundNotes: rounds.join('\n'), endText });
const ITEMS = [
  T('spice-electrodes', 'Set of electrode pads', ['upper-belly', 'lower-belly', 'side-belly'], 0.5,
    'four sticky gel pads wired to a small box with a dial',
    'stuck in a square around the navel; the pulses make the stretched belly twitch and clench around everything inside it',
    ['a low tingle; the belly flutters in little ripples', 'the dial goes up a notch and the muscles clench hard against the pressure, then let go', 'the pulses come in an uneven rhythm that is impossible to brace for'],
    'the box is switched off and the pads peel away one by one, leaving warm pink squares'),
  T('spice-navel-vacuum', 'Navel vacuum cup', ['navel'], 1,
    'a clear suction cup with a small hand trigger',
    'sealed over the navel; each squeeze of the trigger draws it further out into the cup',
    ['the cup grips and the navel is tugged gently outward', 'another squeeze; the navel stands out plump and very sensitive inside the clear cup', 'a fingertip taps the cup and the tug is felt deep inside'],
    'the seal breaks with a soft pop, leaving the navel puffy, pushed out and tender'),
  T('spice-compression', 'Compression machine', ['upper-belly', 'lower-belly'], 1,
    'a padded frame with two broad plates driven slowly together by a motor',
    'closed around the belly front to back; the plates press in, hold, then ease off in slow cycles',
    ['the first slow squeeze: the belly flattens and bulges out at the sides', 'the plates close a little further and hold for a long count before easing', 'full press; there is nowhere left for the pressure to go and breathing is shallow'],
    'the plates hum apart and the belly springs back round and wobbling'),
  T('spice-oblique-vice', 'Oblique vice', ['side-belly'], 1,
    'a hand-cranked clamp with two curved leather pads',
    'set on both sides of the waist; every turn of the crank pushes the belly further forward',
    ['a half turn; the pads settle snugly into the sides', 'another turn with a click; the belly is forced forward into a tight dome', 'one last click and it is locked there, sides pinned, the front drum-tight'],
    'the crank spins back and the sides fill out again with a long groan of relief'),
  T('spice-wand', 'Vibrating massage wand', ['lower-belly', 'navel'], 0,
    'a heavy corded massager with a soft round head',
    'pressed against the taut belly so the whole thing hums and trembles',
    ['the buzz spreads through the belly like a struck drum', 'the head circles the navel slowly without quite touching it', 'it is held still on the tightest spot at full power'],
    'the wand clicks off and the belly keeps tingling'),
  T('spice-sandbag', 'Weighted sandbag', ['upper-belly'], 0.5,
    'a soft canvas bag full of warm sand',
    'laid on top of the belly while lying back; it sinks in and pushes the pressure out to the sides',
    ['the weight settles and a long gurgle answers it', 'every breath has to lift the bag', 'the bag is rocked slowly from side to side'],
    'the bag is lifted off and the belly rises like dough'),
  T('spice-oil', 'Bottle of warm oil', [], 0, 'a small bottle of warmed massage oil',
    'poured over the belly and worked in with both hands until the tight skin shines',
    ['warm oil runs down the curve and is caught by slow hands', 'long strokes from the ribs to the hips, following the tightest skin', 'small circles around the navel, slippery and unhurried'],
    'the last of the oil is smoothed in and the belly gleams'),
  T('spice-ice', 'Bowl of ice cubes', [], 0, 'a steel bowl of melting ice', 'traced slowly over hot, stretched skin',
    ['the first touch makes the whole belly jump', 'a cube is left to melt in the navel', 'cold water trickles down both sides'],
    'the bowl is set aside and a warm palm chases the chill away'),
  T('spice-feather', 'Long feather', [], 0, 'a long stiff ostrich feather', 'drawn over the tightest parts of the belly, where the skin feels everything',
    ['feather-light lines from the ribs to the hips', 'it finds the one spot that makes the belly jump, and stays there', 'laughing hurts now, and that is the point'],
    'the feather is tucked away, still a threat'),
  T('spice-marker', 'Skin marker', [], 0, 'a black skin-safe marker', 'used to draw lines, numbers and notes on the growing belly',
    ['a dotted line is drawn where the belly ends right now', 'the old line has stretched; a new one goes on past it', 'something cheeky is written across the front'],
    'the cap clicks back on; the lines stay, stretching as the belly grows'),
  T('spice-ultrasound', 'Ultrasound probe', [], 0, 'a handheld probe with cold gel and a small grey screen', 'slid over the belly to look at the pressure inside',
    ['cold gel, then the probe; grey shapes swirl on the screen', 'it is pressed in firmly to see a loop shift out of the way', 'the screen is turned so they can see how packed they are'],
    'the gel is wiped off with a warm cloth'),
  T('spice-band', 'Wide resistance band', ['upper-belly', 'lower-belly'], 0.5, 'a wide rubber exercise band', 'wrapped twice around the middle; it squeezes harder the more the belly grows',
    ['the rubber creaks as it takes the strain', 'the belly bulges above and below the band', 'a finger hooks the band, pulls it out and lets it snap back'],
    'the band is unwound and leaves a pink stripe behind'),
];
// Items that already exist in the World but have blank story text: only the blanks are filled.
const FILL = {
  'inflatable-corset': { description: 'a laced corset with air chambers and its own little squeeze bulb', usage: 'laced on, then puffed up so it hugs tighter from every side while the belly pushes back',
    roundNotes: 'a few puffs and the chambers firm up all round\nthe corset and the belly fight for the same space\none more puff; the laces creak and breath comes in sips', endText: 'the valve hisses, the corset goes slack and the belly surges forward' },
  'ratchet-strap': { usage: 'cinched above and below so all the pressure is trapped in the middle', roundNotes: 'click by click the straps bite in and the middle bulges\none more click; the bulge is shiny and tight\na knuckle taps the trapped bulge and it answers like a drum',
    endText: 'the ratchets release with a snap and the belly spreads out again' },
};
const CORSET = 'inflatable-corset'; const STRAPS = 'ratchet-strap';

// ------------------------------------------------------------------------------------------ builders
let setKey = ''; let setName = ''; let n = 0;
const rules = [];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const sid = () => `s-spice-${setKey}-${++n}`;
const direct = (text, replies = 1, ending = '', rounds = '') => ({ id: sid(), type: 'direct', text, replies, ending, ...(rounds ? { rounds } : {}) });
const add = (name, when, onlyIf, steps) => rules.push({ id: `spice-${setKey}-${slug(name)}`, name, set: setName, enabled: true, when,
  onlyIf: { repeat: 'once', chance: 100, cooldown: 0, condition: '', greetings: [], ...onlyIf }, do: steps });
const at = (pct) => ({ type: 'capacity_reaches', who: 'player', percent: pct[0], percentAlt: pct[1] ?? '', direction: 'up' });
// A prop comes out at a capacity. Queued, so it never knocks another prop off.
const prop = (pct, chance, name, item, itemName, flavour, replies = 3) => add(name, at(pct), { chance }, [
  { id: sid(), type: 'item', who: 'player', state: 'on', item, itemName, by: 'base', queue: true, replies }, ...(flavour ? [direct(flavour)] : [])]);
// A moment at a capacity; rounds = what each following reply adds.
const moment = (pct, chance, name, text, rounds = [], ending = '') => add(name, at(pct), { chance }, [direct(text, Math.max(1, rounds.length), ending, rounds.join('\n'))]);
// The player chooses.
const choice = (pct, chance, name, prompt, options) => add(name, at(pct), { chance }, [{ id: sid(), type: 'ask', mode: 'options', decider: 'player', mandatory: false, allowRandom: true, replies: 2, prompt,
  options: options.map(([label, text]) => ({ id: sid(), label, text, do: [] })) }]);
// Random events every few replies, dealt like a deck (no repeats), picked by how full the player is.
const deck = (every, offset, chance, low, mid, high) => {
  const draw = (list) => [{ id: sid(), type: 'random', mode: 'one', noRepeat: true, options: list.map(t => ({ id: sid(), weight: 1, do: [direct(t)] })) }];
  add('Random events', { type: 'every_n_replies', n: every, offset }, { repeat: 'always', chance, condition: 'not DeviceInUse' }, [
    { id: sid(), type: 'if', branches: [{ id: sid(), when: 'Capacity >= 70', do: draw(high) }, { id: sid(), when: 'Capacity >= 35', do: draw(mid) }], else: draw(low) }]);
};
const begin = (key, name) => { setKey = key; setName = name; n = 0; };

// ------------------------------------------------------------------------------------------ sets
begin('any', 'Any scene – props & pressure');
prop([20, 28], 70, 'Electrode pads', 'spice-electrodes', 'Set of electrode pads', '[Char] keeps the dial in hand and watches [Player]\'s face for every twitch.');
prop([32, 40], 65, 'Isolation straps', STRAPS, 'Ratchet isolation strap', '[Char] works the ratchets one slow click at a time.');
prop([42, 50], 65, 'Inflatable corset', CORSET, 'Inflatable corset');
prop([52, 58], 65, 'Navel vacuum', 'spice-navel-vacuum', 'Navel vacuum cup', '[Char] is fascinated by how far [Player]\'s navel can be coaxed out.');
prop([62, 68], 60, 'Oblique vice', 'spice-oblique-vice', 'Oblique vice');
prop([74, 80], 60, 'Compression machine', 'spice-compression', 'Compression machine', '[Char] starts the cycle and stays close, one hand on the controls.');
moment([25, 35], 75, 'Two-handed squeeze', '[Char] takes [Player]\'s belly in both hands and squeezes it by hand.',
  ['a slow testing squeeze to feel how much give is left', 'a deeper squeeze that shifts the pressure around with a loud gurgle', 'a long firm squeeze from both sides, held until [Player] squirms, then released'], '[Char] lets go and smooths both palms over the belly.');
moment([45, 55], 70, 'Takes a seat', '[Char] sits down on [Player]\'s belly.',
  ['[Char] lowers onto it gradually, feeling it dip and push back', '[Char] settles in with full weight as if it were a favourite cushion', '[Char] shifts and wriggles to get comfortable while it groans underneath'], '[Char] gets up and the belly rebounds, round and wobbling.');
moment([65, 72], 60, 'Bounce', '[Char] straddles [Player]\'s belly and starts to bounce on it.',
  ['small, careful bounces to find the spring in it', 'a real rhythm now; the belly sloshes or creaks with each landing', 'one last big bounce that knocks the breath out of [Player]'], '[Char] slides off, breathless and grinning.');
moment([85, 90], 80, 'Too tight to touch', '[Player]\'s belly is so tight that even a fingertip is felt everywhere. [Char] notices and makes the most of it.', ['one fingertip, one slow line', 'a light flick, and [Char] listens to the sound it makes']);
choice([38, 48], 60, 'Your pick', '[Char] steps back to look at your belly. "So. What next?"', [
  ['Squeeze it', '[Player] asks for a squeeze; [Char] gives a long, two-handed one.'], ['Sit on it', '[Player] dares [Char] to sit on the belly, and [Char] does.'],
  ['Just rub it', '[Player] asks for something gentle; [Char] rubs slow warm circles.'], ['You choose', '[Player] leaves it up to [Char], who does something [Player] did not expect.']]);
deck(4, 2, 65, [
  '[Char] pokes [Player]\'s belly with one finger to check how soft it still is, and comments on it.', '[Char] rests a hand on [Player]\'s belly mid-sentence and leaves it there.',
  'A loud gurgle from [Player]\'s belly interrupts the conversation. [Char] reacts to it.', '[Char] tugs [Player]\'s waistband and lets it snap back.',
  '[Char] presses an ear to [Player]\'s belly and describes what can be heard.', '[Char] makes a teasing prediction about how [Player] will look later.'], [
  '[Char] drums a short rhythm on [Player]\'s belly and seems pleased with the sound.', '[Char] gives [Player]\'s belly a quick jiggle from underneath and watches it wobble.',
  'A button, seam or waistband on [Player]\'s clothes gives way at the worst possible moment.', '[Char] makes [Player] stand up and turn sideways to show off the profile.',
  '[Char] leans full weight on [Player]\'s belly with both forearms while carrying on talking.', '[Char] hugs [Player] tightly from the front, belly squashed between them.',
  '[Char] blows a raspberry on [Player]\'s belly without warning.'], [
  'Something small forces [Player] to move, and moving is a real struggle at this size.', '[Char] flicks [Player]\'s belly and it rings like a drum.',
  'A long creak comes from [Player]\'s belly. Everyone goes quiet for a second.', '[Char] traces a stretched, shiny patch of skin and asks what it feels like there.',
  '[Char] pushes down slowly on the very top of [Player]\'s belly to see how much it still gives.', '[Player] catches sight of a reflection and [Char] enjoys the reaction.',
  '[Char] rocks [Player]\'s belly gently from side to side, unhurried.']);

begin('clinic', 'Clinic & lab');
moment([5, 10], 85, 'Baseline exam', '[Char] does a baseline exam before going further: cool hands on [Player]\'s belly, questions in a professional tone, and notes on a chart.', ['pressing each corner of the belly and asking for a number from one to ten']);
prop([15, 20], 70, 'Listening in', 'dev-factory-stethoscope', 'Stethoscope', '[Char] listens in several spots and says "interesting" without explaining.', 2);
prop([28, 34], 70, 'Scan', 'spice-ultrasound', 'Ultrasound probe', '[Char] narrates the scan for the record.');
prop([40, 46], 70, 'Muscle response test', 'spice-electrodes', 'Set of electrode pads', '[Char] calls out each setting before using it and logs the reaction.');
prop([54, 60], 65, 'Navel eversion test', 'spice-navel-vacuum', 'Navel vacuum cup', '[Char] measures how far the navel stands out and writes it down.');
moment([50, 64], 60, 'Palpation', '[Char] performs a thorough palpation: [Player]\'s belly is kneaded by hand, section by section.', ['the upper belly, in slow presses', 'the sides, squeezed inward together', 'the lower belly, deep and patient, asking [Player] to breathe out']);
prop([72, 78], 65, 'Compression trial', 'spice-compression', 'Compression machine', '[Char] reads out the protocol: three cycles, each one longer.');
moment([86, 92], 80, 'Second opinion', '[Char] speaks into a recorder, describing [Player]\'s condition in clinical language that cannot quite hide the excitement.');
deck(5, 3, 65, [
  '[Char] asks [Player] an oddly personal intake question and writes down the answer.', '[Char] warms cold hands on [Player]\'s belly and calls it procedure.', 'A monitor beeps; [Char] glances at it, says nothing, and keeps going.', '[Char] taps along [Player]\'s belly with two fingers, listening to the pitch change.'], [
  '[Char] asks [Player] to cough, and studies how the belly moves.', '[Char] draws a neat circle around the tightest spot and dates it.', '[Char] has [Player] try to touch their toes "for the range-of-motion score".', '[Char] adjusts the exam table so [Player]\'s belly is under the bright lamp.', '[Char] compares [Player] to an earlier test subject, and [Player] is winning.'], [
  '[Char] checks the reading twice, then a third time.', '[Char] asks [Player] to describe the pressure in exactly three words.', '[Char] flicks the belly and times how long it quivers.', '[Char] quietly locks the results in a drawer: nobody would believe these numbers.']);

begin('dungeon', 'Dungeon & dominance');
prop([8, 14], 70, 'Collared', 'dev-factory-collar', 'Collar and leash', '[Char] explains one simple rule for tonight and has [Player] repeat it.');
prop([22, 28], 70, 'Strapped in', STRAPS, 'Ratchet isolation strap', '[Char] makes [Player] count every click out loud.');
prop([34, 40], 60, 'Blindfolded', 'dev-factory-blindfold', 'Blindfold', '[Char] goes silent and lets [Player] guess what comes next.');
prop([46, 52], 65, 'Current', 'spice-electrodes', 'Set of electrode pads', '[Char] ties the dial to [Player]\'s manners: every slip earns a notch.');
moment([42, 56], 65, 'Throne', '[Char] uses [Player]\'s belly as a throne.', ['[Char] sits down on it without asking and crosses both legs', '[Char] issues orders from up there, bouncing once for each', '[Char] leans back and praises how well [Player] holds the weight'], '[Char] rises at last and gives the belly an approving pat.');
prop([60, 66], 65, 'The vice', 'spice-oblique-vice', 'Oblique vice', '[Char] pauses with a hand on the crank until [Player] asks nicely.');
prop([74, 80], 60, 'Corset training', CORSET, 'Inflatable corset', '[Char] has [Player] stand up straight and hold the posture.');
choice([30, 44], 60, 'Reward or punishment', '[Char] tilts your chin up. "You get to choose this once."', [
  ['Reward', '[Char] rewards [Player]: slow strokes over the belly and quiet praise.'], ['Punishment', '[Char] punishes [Player]: a long hard squeeze, held for a full count of ten.'], ['Beg', '[Player] begs, and [Char] takes a long time to decide.']]);
moment([88, 94], 80, 'Presentation', '[Char] has [Player] present the belly, hands behind the back, and walks a slow circle around it.', ['inspecting from every side without a word', 'delivering the verdict at last']);
deck(4, 3, 65, [
  '[Char] snaps fingers and points to where [Player] should be.', '[Char] corrects [Player]\'s posture with one finger under the belly.', '[Char] asks a question and expects to be answered properly, with the right title.', '[Char] lets a silence stretch until [Player] fidgets.'], [
  '[Char] slaps [Player]\'s belly lightly and watches the ripple.', '[Char] orders [Player] to hold perfectly still while the belly is kneaded.', '[Char] rests a boot on [Player]\'s belly and leans in, just a little.', '[Char] has [Player] say out loud how big they have become.', '[Char] whispers what will happen if [Player] makes one more sound.'], [
  '[Char] presses down with one palm and asks whether [Player] is finished. The question is a trap.', '[Char] lets [Player] rest against them for exactly one minute.', '[Char] bounces [Player]\'s belly in both hands as if weighing it.', '[Char] kneels to eye level and says how proud they are, which is somehow worse.']);

begin('home', 'Cozy night in');
moment([8, 15], 80, 'Couch cuddle', '[Char] pulls [Player] close on the couch and slips a warm hand onto the belly.', ['getting comfortable together', 'idle circles while talking about something ordinary']);
prop([22, 30], 75, 'Warm oil massage', 'spice-oil', 'Bottle of warm oil', '[Char] checks in softly between strokes.');
prop([36, 42], 60, 'Keeping track', 'dev-factory-tape', 'Tape measure', '[Char] is delighted by the number and wants to beat it.', 2);
moment([44, 52], 65, 'Favourite pillow', '[Char] lies down with their head on [Player]\'s belly.', ['listening to it with closed eyes', 'nuzzling in deeper so the belly has to push back', 'giving it a long hug, squeezing with both arms']);
moment([56, 64], 60, 'Playful bounce', '[Char] climbs into [Player]\'s lap and sits on the belly, laughing.', ['balancing up there and holding [Player]\'s hands', 'a few gentle bounces, checking [Player]\'s face each time', 'a braver bounce, then a kiss'], '[Char] slides down beside [Player] again.');
prop([66, 72], 60, 'Buzzing', 'spice-wand', 'Vibrating massage wand', '[Char] looks for the spot that makes [Player] melt.');
choice([48, 60], 60, 'What feels good?', '[Char] strokes your belly. "Tell me what you want, love."', [
  ['More rubbing', '[Char] rubs slow, firm circles until [Player] sighs.'], ['Squeeze me', '[Char] wraps both arms around the belly and squeezes lovingly.'], ['Lie on me', '[Char] lies across [Player]\'s belly with full, warm weight.'], ['Hold me', '[Char] holds [Player] from behind, hands cradling the belly from below.']]);
moment([84, 90], 80, 'So proud', '[Char] cannot stop admiring [Player], and says so with hands and words while helping [Player] get comfortable.');
deck(4, 2, 60, [
  '[Char] feeds [Player] a small bite of something sweet.', '[Char] steals the blanket, then shares it, tucking it around the belly.', '[Char] kisses [Player]\'s belly and carries on as if nothing happened.', '[Char] asks what [Player] has been daydreaming about.'], [
  '[Player]\'s shirt rides up and refuses to stay down. [Char] thinks it is adorable.', '[Char] balances a cup or the TV remote on [Player]\'s belly and is very proud of it.', '[Char] talks directly to [Player]\'s belly as if it could answer.', '[Char] measures the belly with their arms and announces they can still just about reach around.', '[Char] tickles the sides of [Player]\'s belly.'], [
  '[Player] cannot get up from the couch without help, and [Char] takes a while to be useful.', '[Char] fetches pillows and builds a nest to prop [Player] up.', '[Char] rests their forehead on the tight belly and hums, feeling it vibrate.', '[Char] tries to hug all of [Player] at once, and fails.']);

begin('show', 'Game show & party');
moment([5, 10], 85, 'Big introduction', '[Char] introduces [Player] to the crowd like a star contestant, belly first.');
prop([18, 24], 70, 'Signed by the audience', 'spice-marker', 'Skin marker', 'Someone in the crowd wants an autograph the other way around.', 2);
prop([30, 36], 65, 'Tickle round', 'spice-feather', 'Long feather', '[Char] announces the rule: laughing costs a point.');
moment([40, 48], 70, 'Guess the size', '[Char] has the audience shout out guesses for how big around [Player] is.', ['wild guesses fly in from every side', '[Char] measures, drags out the reveal and announces the winner']);
prop([50, 56], 65, 'Corset challenge', CORSET, 'Inflatable corset', '[Char] starts a countdown and the crowd counts along.');
moment([58, 66], 65, 'Bouncy castle', '[Char] declares [Player]\'s belly the official bouncy castle.', ['[Char] goes first and sits down with a flourish', 'bouncing to the beat of the music while the crowd claps', 'the big finish: one enormous bounce'], '[Char] takes a bow and makes [Player] take one too.');
choice([44, 54], 65, 'Pick a door', '[Char] sweeps an arm toward three doors. "Which one, contestant?"', [
  ['Door 1', 'Behind door 1: a squeezing contest. [Char] and a volunteer squeeze [Player]\'s belly from both sides.'], ['Door 2', 'Behind door 2: a pampering break. [Char] rubs [Player]\'s belly while the crowd says "aww".'], ['Door 3', 'Behind door 3: the drum solo. [Char] plays [Player]\'s belly like a drum.']]);
prop([72, 78], 60, 'The big squeeze', 'spice-compression', 'Compression machine', '[Char] unveils it from under a sheet to a drum roll.');
moment([88, 94], 80, 'Final round', '[Char] drops the volume to a hush: final round. All eyes are on [Player]\'s belly.', ['the crowd holds its breath', 'the crowd roars']);
deck(4, 3, 70, [
  '[Char] hands [Player] a ridiculous sash or hat to wear.', 'A heckler shouts something cheeky and [Char] turns it into a joke.', '[Char] asks [Player] a trivia question with a silly penalty for a wrong answer.', '[Char] throws confetti for no good reason.'], [
  '[Char] picks a volunteer who gets exactly one poke.', 'The band plays a tuba note every time [Player] moves.', '[Char] sends [Player] on a waddle down the catwalk.', '[Char] rubs [Player]\'s belly for luck and spins a prize wheel.', 'Two people in the crowd start a bet about [Player], loudly.'], [
  'The front row nervously opens umbrellas.', '[Char] interviews [Player], microphone held against the creaking belly.', '[Char] tries to put a winner\'s belt on [Player]. It does not come close to fitting.', 'The crowd starts chanting [Player]\'s name.']);

begin('gym', 'Gym & endurance');
moment([8, 14], 80, 'Warm-up', '[Char] leads a warm-up: deep belly breaths, hands on [Player]\'s middle, correcting the form.');
prop([20, 28], 75, 'Resistance training', 'spice-band', 'Wide resistance band', '[Char] counts reps while the band bites in.');
moment([34, 42], 65, 'Plank', '[Char] has [Player] try a plank, but the belly touches the floor first.', ['[Char] insists it still counts', '[Char] adds a hand on the back, pressing [Player] down onto the belly']);
prop([46, 52], 65, 'Added weight', 'spice-sandbag', 'Weighted sandbag', '[Char] calls it core work.');
moment([56, 64], 65, 'Exercise ball', '[Char] uses [Player]\'s belly as an exercise ball.', ['[Char] sits on it to test the bounce', 'ten controlled bounces, counted aloud', 'ten more, faster, "for the finish"'], '[Char] hops off and hands [Player] a towel.');
prop([68, 74], 60, 'Side crunch', 'spice-oblique-vice', 'Oblique vice', '[Char] promises it does wonders for the obliques.');
choice([40, 50], 60, 'Next exercise', '[Char] flips the page on the clipboard. "Your call, champ."', [
  ['Squats', '[Player] tries squats while [Char] spots the belly from below.'], ['Stretching', '[Char] bends [Player] slowly backward so the belly is pulled tight.'], ['Rest', '[Char] allows a short rest and massages the strain out by hand.']]);
moment([86, 92], 80, 'Personal best', '[Char] announces a new personal best and makes [Player] flex, belly and all.');
deck(5, 2, 65, [
  '[Char] blows a whistle and changes the plan.', '[Char] checks [Player]\'s form by pressing on the belly.', '[Char] tosses [Player] a water bottle and a compliment.', '[Char] slaps a sticker on the progress chart.'], [
  '[Char] challenges [Player] to pick something up off the floor.', '[Char] bumps their own stomach against [Player]\'s belly in celebration.', '[Player] sees the result in the gym mirror.', '[Char] kneads a cramp out of [Player]\'s side with strong thumbs.'], [
  '[Char] spots [Player] with both arms under the belly, taking the weight.', '[Char] calls "one more!", and it is never just one more.', 'The gym floor creaks under [Player]. [Char] calls that progress.', '[Char] has [Player] hold a deep breath on top of all that pressure.']);

begin('rivals', 'Bets & dares');
moment([6, 12], 85, 'The bet', '[Char] proposes a bet about how far [Player] can go, with a stake that would be embarrassing to lose.');
prop([20, 26], 70, 'Evidence', 'dev-factory-camera', 'Phone camera', '[Char] wants proof for later.', 2);
prop([32, 38], 65, 'Ice dare', 'spice-ice', 'Bowl of ice cubes', '[Char] bets [Player] cannot stay quiet.');
moment([40, 46], 65, 'Squeeze-off', '[Char] challenges [Player] to keep a straight face while being squeezed.', ['an easy squeeze to lull [Player]', 'a sudden hard one from both sides', 'the longest one yet, eye to eye']);
prop([52, 58], 60, 'Loser wears it', STRAPS, 'Ratchet isolation strap', '[Char] claims to have won the last round and collects.');
moment([60, 68], 60, 'Dare: ten bounces', '[Char] dares [Player] to take ten bounces on the belly without tapping out.', ['bounces one to three, with commentary', 'four to seven, harder', 'eight, nine, and a long pause before ten'], '[Char] admits, grudgingly, that it was impressive.');
prop([72, 78], 60, 'Double or nothing', 'spice-navel-vacuum', 'Navel vacuum cup', '[Char] raises the stakes.');
choice([28, 36], 65, 'Truth or dare', '[Char] leans in with a grin. "Truth or dare?"', [
  ['Truth', '[Char] asks [Player] a pointed question about how all this really feels, and will not accept a dodge.'], ['Dare', '[Char] dares [Player] to let the belly be used as a seat for the next minute, and sits.'], ['You first', '[Player] turns it around; [Char] has to do the dare instead, and it involves [Player]\'s belly.']]);
moment([86, 92], 80, 'Last chance', '[Char] offers [Player] one last chance to back out of the bet, clearly hoping the answer is no.');
deck(4, 2, 70, [
  '[Char] does a mocking impression of [Player].', '[Char] flicks [Player]\'s belly and denies it.', '[Char] changes the rules of the bet slightly.', '[Char] claims to have done far better at this.'], [
  '[Char] pokes the belly every time [Player] tries to finish a sentence.', '[Char] uses [Player]\'s belly as an armrest while gloating.', '[Char] says something kind by accident, then covers for it.', '[Char] bets [Player] cannot see their own feet.', '[Char] shoves [Player] playfully to watch the wobble.'], [
  '[Char] stops joking for a moment, honestly impressed.', '[Char] puts an ear to the belly, then backs off a step.', '[Char] tries to calculate the winnings and keeps losing count.', '[Char] offers a hand up, then lets go halfway.']);

begin('machine', 'Factory & test rig');
moment([5, 12], 85, 'Self-test', 'The rig runs its self-test around [Player]: arms unfold, lights sweep the belly, and [Char] reads out the status lines.');
prop([18, 25], 70, 'Sensor pads', 'spice-electrodes', 'Set of electrode pads', 'Each reading appears on a screen that [Char] angles so [Player] can see.');
prop([32, 38], 70, 'Clamping station', STRAPS, 'Ratchet isolation strap', 'The rig indexes [Player] to the next station with a clunk.');
prop([45, 52], 65, 'Side press', 'spice-oblique-vice', 'Oblique vice', '[Char] signs off each turn on a checklist.');
moment([40, 58], 60, 'Manual override', 'The automatic cycle stalls and [Char] steps in to do it by hand, squeezing [Player]\'s belly in time with the missing machine.', ['matching the rhythm of the rig', 'pressing deeper than the rig ever did', 'the rig restarts, but [Char] does not stop right away']);
prop([62, 68], 65, 'Vacuum station', 'spice-navel-vacuum', 'Navel vacuum cup', 'A green light means the seal is good.');
prop([75, 82], 65, 'Main press', 'spice-compression', 'Compression machine', 'A warning light spins while the plates move into place.');
moment([70, 74], 55, 'Load test', '[Char] performs the load test in person by climbing onto [Player]\'s belly.', ['standing the clipboard aside and sitting down with full weight', 'a set of measured bounces, one per checkbox'], '[Char] stamps the form: PASSED.');
moment([88, 94], 80, 'Out of range', 'The gauge needle swings past the printed scale. [Char] taps the glass, then draws a new mark.', ['the rig asks for confirmation to continue']);
deck(5, 3, 65, [
  'A conveyor jerks forward half a metre and stops.', 'A robotic arm prods [Player]\'s belly and files a report.', 'A recorded voice thanks [Player] for their patience.', '[Char] oils a squeaky joint and compares it to the sounds from [Player].'], [
  'A stamp comes down and marks [Player]\'s belly "IN PROGRESS".', 'Rollers glide over [Player]\'s belly in a slow wave.', 'The rig weighs [Player], beeps, and weighs again.', 'A brush arm buffs [Player]\'s belly to a shine.', '[Char] thumps the belly like a melon to check the tone.'], [
  'An amber light comes on. [Char] covers it with a sticky note.', 'The rig politely suggests a larger safety distance.', 'A padded arm bounces lightly on [Player]\'s belly, over and over, testing the rebound.', 'Every machine in the room goes quiet at once, and the only sound is [Player]\'s belly.']);

// ------------------------------------------------------------------------------------------ install
async function main() {
  const call = async (path, body) => {
    const r = await fetch(BASE + path, body ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  const world = await call('/api/world');
  const haveItems = new Map(world.items.map(i => [i.id, i]));
  let itemsAdded = 0; let filled = 0;
  for (const it of ITEMS) if (!haveItems.has(it.id)) { world.items.push(it); itemsAdded++; }
  for (const [id, prose] of Object.entries(FILL)) {
    const it = haveItems.get(id);
    if (!it) { world.items.push({ id, name: id === CORSET ? 'Inflatable corset' : 'Ratchet isolation strap', attachTo: { slots: ['upper-belly', 'lower-belly'], items: [] }, burstPoints: 0.5, ...prose }); itemsAdded++; continue; }
    for (const [k, v] of Object.entries(prose)) if (!String(it[k] || '').trim()) { it[k] = v; filled++; }
  }
  if (itemsAdded || filled) await call('/api/world', world);
  const items = new Set((await call('/api/story-devices')).devices.map(d => d.id));

  const lib = (await call('/api/rules-library')).rules;
  const mine = new Map(rules.map(r => [r.id, r]));
  const have = new Set(lib.map(r => r.id));
  const missing = [...new Set(rules.flatMap(r => r.do.filter(s => s.type === 'item' && !items.has(s.item)).map(s => s.item)))];
  if (missing.length) console.warn('Items these rules use but the World lacks:', missing.join(', '));
  const next = [...lib.map(r => (FORCE && mine.has(r.id) ? mine.get(r.id) : r)), ...rules.filter(r => !have.has(r.id))];
  await call('/api/rules-library', { rules: next });
  console.log(`Items added: ${itemsAdded}, blank item texts filled: ${filled}. Rules added: ${next.length - lib.length}${FORCE ? ' (own rules rewritten)' : ''}; library now has ${next.length}.`);
}
module.exports = { rules, ITEMS };
if (require.main === module) main().catch(e => { console.error('Failed:', e.message); process.exit(1); });
