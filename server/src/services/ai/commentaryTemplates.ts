/**
 * Built-in commentary box: a lead commentator who calls the ball, and a joker beside them.
 * A line is "call" or "call\nremark"; the newline marks the change of speaker.
 *
 * Variety comes from three layers: large pools, [either|or] wording inside each entry, and a
 * per-match memory that uses up a whole pool before any entry comes round again.
 * Jokes never state facts: every score or name comes from the delivery itself.
 */
import type { BallEvent, DeliveryType, ShotType } from '@krikbuzz/shared';

const BALL: Record<DeliveryType, string> = {
  GOOD_LENGTH: 'on a good length', FULL: 'nice and full', YORKER: 'right in the blockhole', FULL_TOSS: 'a juicy full toss', SHORT: 'back of a length', BOUNCER: 'short and nasty',
};
const SHOT: Record<ShotType, string> = {
  LEAVE: 'leaves it', DEFENSIVE: 'defends', DRIVE: 'drives', PULL: 'pulls', CUT: 'cuts', FLICK: 'flicks', SWEEP: 'sweeps', LOFTED: 'goes aerial', SLOG: 'throws the kitchen sink at it', MISS: 'misses',
};

const CALLS = {
  DEFEND: [
    '{bowl} [comes in|runs in], and {bat} just [pats it down|blocks it]. Nothing there.', 'Solid. [Very|Really] solid from {bat}.', "[Straight bat|Big front pad], and that's as far as it goes.",
    '{bat} [gets behind that one|smothers it]. No run.', '[Dead bat|Soft hands] from {bat}, and the ball just sort of gives up.', "That's {ball} from {bowl}, and {bat} [treats it with respect|says no thank you].",
    '{bat} [has a look|takes a peek], [has a think|has a ponder], and keeps it out.', 'Blocked. [We go again|On we go].', '{bowl} [asks the question|has a word with the ball], {bat} [has the answer|has heard it all before].',
    'Right under the eyes. Good defence, that.', "Pushed back [to the bowler|down the track]. {bat}'s in no hurry.", 'No [fuss|drama], no run.', '{bat} keeps that one out, [thank you very much|and quite happily too].', "Good ball, good block. [Honours even|Call it a draw].",
  ],
  FIELDED: [
    '[Hit well|Struck nicely], but straight to the [fielder|man]. No run.', '{bat} {shot}, and [picks out|finds] the fielder {to}. [Shame|Unlucky].', "[Lovely shot|Cracking shot]. Lovely fielding too, so that's nothing.",
    "Ooh, that [had some legs|was hit hard]! Cut off {to}, though.", '{bat} {shot} {to}, [sets off|thinks about one], and [thinks better of it|gets sent straight back].', "There's a man there. [There's always a man there|Of course there is].", 'Stopped {to}. [Sharp work|Tidy stuff] in the field.',
    "{bat} middles it, looks up, and there's [somebody in the way|a pair of hands waiting].", "[Good|Great] intent from {bat}, no reward. Dot ball.", "Nope! [Straight|Right] at him. {bat} [can't believe it|shakes the head].", '{bat} goes looking for the gap {to}. [Gap not found|The gap has moved].', "That's [thumped|clattered] into the ground and gathered. Nothing doing.",
  ],
  LEAVE: [
    '{bat} [has a look|watches it go by] and lets it go.', "Outside off, and {bat} [isn't interested|wants nothing to do with it].", 'Left alone. [Well judged|Good leave].', '{bowl} dangles the carrot. {bat} [is not hungry|has already eaten].',
    'Through to the keeper. {bat} never [moved a muscle|looked tempted].', "[That's a leave|Shoulders arms], and a [confident|haughty] one at that.", "{bat} [waves it through|lets that one go] like [a traffic policeman|a bus that's full].", 'Not playing at those. [Sensible|Very sensible] from {bat}.',
  ],
  BEATEN: [
    'Ooh! [Past the edge|Beaten all ends up]! How did that miss?', "[Oh, that's a beauty|What a ball] from {bowl}! {bat} knew nothing about it.", "{bat} [fishes|has a waft] at it, and catches [fresh air|absolutely nothing].", 'So close! {bowl} [can hardly look|has both hands on his head].',
    "That's [gone past|whistled past] the bat, and {bat} [has a little smile|suddenly studies the pitch].", '{ball}, at {kph} kilometres an hour, and [far too good|way too good] for {bat}.', '[Played and missed|Swing and a miss]. The keeper [oohs|squeals], [the bowler groans|the slips gasp].', "{bat} plays the shot. The ball [had other plans|didn't get the memo].",
    "Missed it by [a whisker|a coat of varnish]!", "[Jaffa|Peach] of a delivery. You just [say well bowled|tip your cap] and move on.",
  ],
  ONE: [
    '[Tucked away|Worked away] {to}, and they [stroll|jog] through for one.', "{bat} {shot} {to}. [Just the single|There's one].", 'Quick single! [Good running|Good call].', '[Nudged|Nurdled] {to}. One more.', "Into the gap {to}, and that's an easy one.", "{bat} [turns the strike over|gets off strike]. [Smart batting|Nicely done].",
    "[Dropped with soft hands|Dabbed down], and they [scamper|pinch] one.", "Not the best connection, but [it'll do|they all count]. One run.", "[Yes! No! Yes!|Wait... yes!] They get through for a single.", "{bowl}'s {ball}, {bat} helps it {to}. Single.", 'One to {bat}. [Keeps things ticking|Keeps the scorers awake].',
    'Pushed {to}, [and off they go|and they take what is on offer].', "That'll be one. [Nothing flashy|No risk at all].", "{bat} [rolls the wrists|opens the face], and it dribbles away {to} for one.", "[They've taken the single|A single there], and the field [shuffles round|has to move again].", 'Easy single {to}. [Somebody|The captain] will not be happy with that.',
    "[Clipped|Eased] {to}, one run, [lovely|job done].", "{bat} wanted more. {bat} [gets one|settles for one].",
  ],
  TWO: [
    "Into the gap {to}, and they'll [come back for|get] two.", "[Good running|Terrific running]! That's turned one into two.", '{bat} {shot} {to}, and it [holds up|slows down] for a couple.', 'They [want two|fancy the second]... and [they get it|they are home]!', "Back for the second! The throw's [a bit wide|not great], and they're in.",
    "Two more. [Lovely placement|Nicely placed] by {bat}.", "[Push hard|Run hard]! That's the call, and it's two.", "In the air for a second, lands safely {to}, and they [pick up|run] two.", "{bat} [threads it|finds the space] {to}. Couple of runs.", "That's [hustled|scrambled] into two. [Great hunger|Good legs].",
  ],
  THREE: [
    'Hauled in just inside the rope! They run three.', "Three! You don't see [many of those|that every day]. [Brilliant|Lung-busting] running.", "[Saved the boundary|Saved one run], and it's cost him his breath. Three to {bat}.", "It [slows up|dies] on the outfield, so {bat} has to run all three. [Poor thing|How old fashioned].",
    '{bat} {shot} {to}, and they [keep running|just keep going]. Three!',
  ],
  FOUR: [
    "Oh, that's [lovely|gorgeous]! Four runs!", "[Shot|What a shot]! {through}, and that's four all the way.", "Bang! [No need to run|Don't bother running] for that. Four!", "{bat} [leans into it|waits for it], and it [races|flies] away {through}. Four!", "That's [creamed|crunched] {through}! Four more to {bat}!", "In the gap, and [it's gone|that's gone]! Four!",
    "{bowl} [serves it up|drops the length], and {bat} [says thank you|helps himself]. Boundary!", "[Gets a chase|The fielder dives]... no! Into the rope! Four runs.", "Oh, that's [disdainful|a bit rude], frankly! Four!", "{ball}, and it's been [dispatched|smashed] {through}! Four!", "Crack! [Listen to that|Hear that]! Four from the moment it left the bat.",
    "{bat} [pierces|splits] the field. Two fielders, one gap, four runs.", "Beautiful! {through}, [along the carpet|like a tracer bullet]. Four!", "That's the shot of [somebody seeing it big|a player in the mood]. Four to {bat}!", "[Up and over|Hit hard, hit clean], one bounce or two, who's counting? Four!", "{bowl} looks at {bat}. {bat} looks at the boundary. Four.",
  ],
  SIX: [
    "Oh, that is [massive|enormous]! Six!", "[That's gone|Gone]! That's gone all the way! Six runs!", "Up... and up... and [out of here|into the crowd]! Six!", '{bat} [clears the front leg|sets the base], swings, and [goodnight|see you later]! Six!', "He's hit that {over}, and it [just keeps going|won't come down]! Six!", "[Wow|Oh my word]! {bowl} [can only watch|just turns and stares]. That's huge!", "Into the stands! [Catch it, sir|Heads up in the crowd]! Six!",
    "{ball}, and {bat} has [launched|absolutely smoked] it {over}! Maximum!", "[Clean|Clean as a whistle]! You could hear that one from the car park. Six!", "Is it? [It is|Yes it is]! Six! {over}!", "No doubt about it! None! {bat} [knew it|didn't even look]. Six!", "That's a [monster|mighty] hit! Six more!", "[Bosh|Boom]! Six! What are you supposed to do about that?",
    '{bowl} misses the length by [an inch|a fraction], and {bat} hits it by a mile. Six!',
  ],
  WIDE: [
    "[Wide|That's a wide]. {bowl} lost his radar there.", "Way down the other side of town. Wide.", "The umpire [spreads the arms|goes full scarecrow]. Wide ball.", "Too [wide|far across], {bowl}. [Free run|Have one on the house].", "{bat} would have needed [a ladder on its side|a longer bat]. Wide called.", "Oh, {bowl}, [what was that|where was that going]? Wide.", "Extra run, extra ball. [Generous|Very generous].", "That one [slipped out|got away]. Wide.",
  ],
  NO_BALL: ["No-ball! {bowl}'s [overstepped|gone over the line]. Free hit coming!", "Siren! [Front foot|He's over the line], no-ball. [Oh dear|Oh no], and it's a free hit.", "No-ball! {bowl} [can't look|wants the ground to open up]. Free hit next."],
  NO_BALL_RUNS: ["No-ball, and {bat}'s taken {runs} off it as well! [Double trouble|Oh dear], and a free hit to come!", "It's a no-ball and it's gone for {runs}! {bowl} is having [a moment|one of those days]. Free hit next!", "Overstepped, and punished! {runs} to {bat}, and [there's more|the free hit still to come]!"],
  BYE: ["Past [the bat|everything], past the keeper, and they [steal|run] {runs}. Byes.", "Nobody got near that one! {runs} in byes.", "The keeper's [missed it|let it through], and off they go. {runs}, byes."],
  LEG_BYE: ["Off the pad, and they [pinch|scamper] {runs}. Leg byes.", "[Clips|Brushes] the leg and runs away. {runs}, off the pads.", "No bat on that, [plenty of leg|only shin]. {runs} in leg byes."],
  BOWLED: ["Bowled him! [All over the place|Clean bowled]! {out} is gone!", "Through him! [Look at the stumps|The stumps are a mess]! {out} is bowled!", "[Timber|Knocked him over]! What a ball from {bowl}! {out}, bowled!", "Missed it... and {bowl} [hasn't|did not miss]! {out} is bowled!", "Oh, that's [ripped through|gone straight through] {out}! Bowled! Listen to this crowd!"],
  CAUGHT: ["In the air... [under it|{field} is there]... taken! {out} is gone!", "Straight up! {field} [waits|settles]... and [swallows it|holds on]! Got him!", "Out! Caught! {out} [can't believe it|is furious with that shot], and {bowl} is off on a run!", "[That's in the air|He's hit that high]! {field}... yes! What a [grab|moment]! {out} goes!", "He's picked out {field}! [Of all the places|All that grass], and it's gone straight to a pair of hands! Out!", "Got him! {field} takes it, {bowl} [roars|punches the air], and {out} has to walk!"],
  LBW: ["Big shout! [Huge shout|Up goes the whole team]! And up goes the finger! {out}'s gone, LBW!", "That looks [dead|plumb]... it is! LBW! {bowl} gets {out}!", "Hit on the pad, right in front! [Don't even ask|You need not ask]! {out} is out!"],
  RUN_OUT: ["Mix up! There's a mix up! Throw comes in... he's gone! {out} is run out!", "They [go|take it on]... {field} [swoops|gathers]... direct hit! {out} is miles short! Run out!", "Yes, no, sorry! {out} is run out, and {field} did it! [Oh, that's a gift|What a shambles]!"],
  STUMPED: ["Down the track, past the bat, and the bails are off! {out} is stumped!", "{out} [goes for a wander|comes dancing down], and {field} [whips them off|says bye bye]! Stumped!"],
} satisfies Record<string, string[]>;

const REMARKS = {
  dot: [
    "I've had livelier cups of tea.", "Riveting. I nearly put my sandwich down.", 'My grandmother would have left that too. Mostly because she would have been asleep.', "The bowler will take it. The crowd would like a refund.", "Dot balls are like vegetables. Good for somebody, apparently.", "That's one for the coaching manual. Page one. The boring page.",
    'You can hear the calculators coming out in the dugout.', "Pressure, my friend. It builds, like washing up.", "Somewhere, a statistician just smiled.", "I blinked. Did I miss anything? No? Lovely.", 'The scoreboard operator has gone for a biscuit.', "Patience is a virtue. I don't have it, but I've heard good things.",
    "He's giving that ball the silent treatment.", 'If that shot were a conversation, it would be about the weather.', "The bowler's strutting now. Look at him. One dot ball and he owns the place.", "That bat has gone very quiet.", "I've seen more movement in a car park.", "Good contest, this. It's chess, with sweating.", 'Nothing happened, and it happened beautifully.', 'The keeper likes it. The keeper likes everything.',
    "Even the pigeons have stopped watching.", 'Bowler one, entertainment nil.',
  ],
  beaten: ["If that had been any closer it would have needed an invitation.", "The bat and the ball are not on speaking terms.", "He's looking at the pitch. It's never the shot, is it? Always the pitch.", "That ball deserved a wicket and a holiday.", 'I felt the breeze from up here.', "You can't edge what you can't reach. That's my motto.", "He'll pretend that was a deliberate leave. Watch."],
  run: [
    "One here, one there. That's how you pay the rent.", 'Singles are like snacks. Before you know it, you have had dinner.', "He ran that like he'd left the oven on.", "I'd have needed a lift for that one.", "Good call. Loud call. I think they heard it at the airport.", "Lovely little run. My knees hurt just watching.", "Bread and butter stuff. And now I'm hungry.", 'Fielder had time to update his profile picture there.',
    "That's not a shot, that's a gentle suggestion.", 'Sneaky. I like sneaky.', "They're not running, they're commuting.", "Not every shot has to be a headline.", "Tick, tick, tick. Like my dentist's waiting room.", "He'll take that. I'd frame it.", 'The bowler gave him a look. The batter gave him a run.', 'Two people, one idea. In my house that never happens.',
    'Very sensible. Suspiciously sensible.', 'A captain somewhere is moving a fielder to where the ball just was.', "That's cricket's version of small talk.", "Off he trots, looking very pleased about it.",
  ],
  four: [
    "Send that one a postcard, it's not coming back.", 'The fielder chased it out of politeness.', "That boundary rope should be sending him an invoice.", 'I would applaud, but I am holding a samosa.', "That's not batting, that's showing off. More, please.", 'The ball boy is getting more exercise than anybody.', 'Somebody apologise to that ball.', "He hit that like it owed him money.",
    'The bowler is now reconsidering his career. And his hairstyle.', "That was so pretty I nearly proposed to it.", "The fielder waved at it. Friendly chap.", "You could set that to music.", "Four runs, no sweat, great hair. Life isn't fair.", 'If I played that shot I would retire on the spot.', "That made a noise I want as my ringtone.", 'Somebody check the fence is all right.',
  ],
  six: [
    "Somebody warn air traffic control!", "That ball has qualified for frequent flyer points.", "I hope whoever caught that wasn't holding a hot drink!", "That's not a six, that's a relocation.", 'The ball has asked for a parachute!', "He's hit that into next Tuesday!", "The moon just ducked!", 'Bowler, do not turn round. Trust me. Do not turn round.', "I've had shorter holidays than that!", "Quick, count the panels on the roof!", "That will come down with snow on it!", 'The crowd get a six and a souvenir. Value for money!',
    'Bring a passport if you are going to fetch that!', "My chair has gone backwards. I've gone backwards. Magnificent!",
  ],
  wicket: [
    "And that's a long, long walk when everybody's watching.", 'He had a plan. It was not a good plan.', "Put the kettle on, somebody's coming in early.", 'The bowler is celebrating like he has found a parking space.', "Oh, the dressing room will be quiet. Nobody make eye contact.", "He'll want that one back. They always want that one back.", "Well, that escalated quickly!", 'And the bat gets the blame. Poor bat.', "I'd hide the gloves in there. Things may be thrown.", "The bowler says he planned it. Of course he planned it.", 'Drama! This is why I never go for a snack.', "That's one way to beat the queue for the showers.",
  ],
  extra: ['Free runs! Everybody loves a gift.', "The batter didn't do a thing, and he's better off. Living the dream.", "That's charity. Lovely, warm-hearted charity.", 'The bowling coach has put his head in a bucket.', "Even the umpire looked surprised.", "I'd like one of those with my lunch, please.", "Bowler's blaming the ball. The ball's blaming the bowler."],
} satisfies Record<string, string[]>;

const FACTS = {
  fifty: ['And that brings up the fifty! {who}, {n} not out! [Take a bow|Raise that bat]!', "There it is, fifty for {who}! [Terrific|Super] knock, this."],
  hundred: ["That's the hundred! {who}, a century! [Stand up, everybody|What an innings]!"],
  stand: ["That's the fifty partnership, too. [These two are getting on famously|They'll be sharing a taxi next].", "Fifty for the partnership. [They should start a band|Somebody break this up]."],
  haul: ["That's {n} wickets for {who}! [He is having a night|Somebody give him the match ball].", "{n} of them now for {who}. [Greedy|Unstoppable]!"],
  boundaries: ["That's {n} boundaries on the bounce! {bowl} needs a hug.", '{n} in a row to the fence! Somebody hide the ball.', "Boundary number {n} on the trot. This is getting silly!"],
  dots: ["That's {n} dots in a row. {bowl} has him tied up like a parcel.", "{n} on the spin without a run. You could cut this tension with a spoon.", "{n} dots on the bounce. {bat} is starting to twitch."],
  need: ["[So|Right], {need} needed off {left} balls. [I can't feel my hands|Nobody leave your seat].", '{need} to win, {left} balls left. [Deep breaths, everyone|This is getting tasty].'],
  over: ["That's the end of the over. {score}.", "And that's over. {score}, with {left} balls to go.", 'Six gone, over done. {score}.', "Over's up. They're {score}."],
  innings: ["And that is the innings! They finish on {score}. [Time for a cuppa|I need a lie down]."],
  won: ["And that's it! It's all over! {result}! [What a game|What a night]!", '{result}! [Hug somebody|Get in]! What a finish to the match!'],
} satisfies Record<string, string[]>;

type Vars = Record<string, string | number>;

/** `uses` holds when each entry was last spoken. */
interface Memory { clock: number; uses: Map<string, number>; lines: Set<string> }
const memories = new Map<string, Memory>();
function memoryOf(matchId: string): Memory {
  let m = memories.get(matchId);
  if (!m) {
    memories.set(matchId, (m = { clock: 0, uses: new Map(), lines: new Set() }));
    if (memories.size > 60) memories.delete(memories.keys().next().value!);
  }
  return m;
}
export const forgetMatch = (matchId: string) => memories.delete(matchId);

/** Unused entries first; after that, one of the quarter that has rested longest. */
function draw(m: Memory, pool: readonly string[], random: () => number): string {
  const rested = [...pool].sort((x, y) => (m.uses.get(x) ?? 0) - (m.uses.get(y) ?? 0));
  const unused = rested.filter((t) => !m.uses.has(t));
  const choices = unused.length ? unused : rested.slice(0, Math.max(1, Math.floor(pool.length / 4)));
  const chosen = choices[Math.floor(random() * choices.length)];
  m.uses.set(chosen, ++m.clock);
  return chosen;
}

function render(template: string, vars: Vars, random: () => number): string {
  const text = template
    .replace(/\[([^\]]+)\]/g, (_, options: string) => { const o = options.split('|'); return o[Math.floor(random() * o.length)]; })
    .replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));
  return text.replace(/(^|[.!?]\s+)([a-z])/g, (_, p, c) => p + c.toUpperCase());
}

const last = (name: string) => name.split(' ').slice(-1)[0];
const RUN_WORDS: Record<number, string> = { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 6: 'six' };

function callKind(b: BallEvent): keyof typeof CALLS {
  if (b.isWicket) return b.wicketType!;
  if (b.extraType === 'NO_BALL') return b.batterRuns ? 'NO_BALL_RUNS' : 'NO_BALL';
  if (b.extraType) return b.extraType;
  if (b.batterRuns) return ({ 1: 'ONE', 2: 'TWO', 3: 'THREE', 4: 'FOUR', 6: 'SIX' } as const)[b.batterRuns as 1 | 2 | 3 | 4 | 6];
  if (b.animation === 'LEAVE' || b.animation === 'BEATEN') return b.animation;
  return b.shotType === 'DEFENSIVE' ? 'DEFEND' : 'FIELDED';
}

/** Something true and worth saying about the situation, or null. */
function situation(b: BallEvent): { kind: keyof typeof FACTS; vars: Vars } | null {
  const s = b.state;
  const score = `${s.runs} for ${s.wickets}`;
  const left = s.oversLimit * 6 - s.legalBalls;
  if (s.matchComplete) return { kind: 'won', vars: { result: s.result! } };
  if (s.inningsComplete) return { kind: 'innings', vars: { score } };
  const batter = [s.striker, s.nonStriker].find((p) => p?.id === b.striker.id);
  const crossed = (mark: number) => !!batter && batter.runs >= mark && batter.runs - b.batterRuns < mark;
  if (crossed(100)) return { kind: 'hundred', vars: { who: last(b.striker.name) } };
  if (crossed(50)) return { kind: 'fifty', vars: { who: last(b.striker.name), n: batter!.runs } };
  if (b.isWicket && b.wicketType !== 'RUN_OUT' && s.bowler && s.bowler.wickets >= 3) return { kind: 'haul', vars: { who: last(b.bowler.name), n: s.bowler.wickets } };
  if (!b.isWicket && s.partnership.runs >= 50 && s.partnership.runs - b.totalRuns < 50) return { kind: 'stand', vars: {} };
  const streak = (test: (k: string) => boolean) => { let n = 0; for (let i = s.thisOver.length - 1; i >= 0 && test(s.thisOver[i].kind); i--) n++; return n; };
  const fences = streak((k) => k === 'four' || k === 'six');
  if (fences >= 2) return { kind: 'boundaries', vars: { n: RUN_WORDS[fences] ?? fences } };
  const dots = streak((k) => k === 'dot');
  if (dots >= 3 && !s.overComplete) return { kind: 'dots', vars: { n: RUN_WORDS[dots] ?? 'five' } };
  if (s.required && left <= 18 && left % 3 === 0) return { kind: 'need', vars: { need: s.required.runs, left } };
  if (s.overComplete) return { kind: 'over', vars: { score, left } };
  return null;
}

export function templateCommentary(b: BallEvent, random: () => number = Math.random): string {
  const m = memoryOf(b.matchId);
  const kind = callKind(b);
  const { zone } = b.trajectory;
  const straight = zone === 'straight';
  const behind = zone === 'behind the keeper';
  const vars: Vars = {
    bat: last(b.striker.name), bowl: last(b.bowler.name), out: b.dismissed ? last(b.dismissed.name) : '', field: b.fielder ? last(b.fielder.name) : 'the fielder',
    ball: BALL[b.deliveryType], shot: SHOT[b.shotType], kph: b.trajectory.speedKph, runs: RUN_WORDS[b.batterRuns || b.extras] ?? String(b.batterRuns || b.extras),
    to: straight ? 'down the ground' : behind ? 'behind the keeper' : `towards ${zone}`, through: straight ? 'straight down the ground' : behind ? 'past the keeper' : `through ${zone}`,
    over: straight ? "back over the bowler's head" : `over ${zone}`,
  };
  const fact = situation(b);
  const mood: keyof typeof REMARKS = b.isWicket ? 'wicket' : b.extraType ? 'extra' : b.batterRuns === 6 ? 'six' : b.batterRuns === 4 ? 'four' : b.batterRuns ? 'run' : kind === 'BEATEN' ? 'beaten' : 'dot';
  const chance = { wicket: 0.9, six: 0.9, four: 0.7, extra: 0.6, beaten: 0.6, run: 0.45, dot: 0.45 }[mood];

  const compose = () => {
    const call = render(draw(m, CALLS[kind], random), vars, random);
    if (fact) return `${call}\n${render(draw(m, FACTS[fact.kind], random), { ...vars, ...fact.vars }, random)}`;
    return random() < chance ? `${call}\n${draw(m, REMARKS[mood], random)}` : call;
  };
  let line = compose();
  for (let i = 0; i < 6 && m.lines.has(line); i++) line = compose();
  m.lines.add(line);
  return line;
}
