/**
 * Event details taken from the official Kashiyatra'27 Events Rulebook
 * (RULEBOOK.pdf). Keyed by event slug.
 *
 * Applied on top of events.data.ts (seed) and by
 * scripts/applyRulebookToEvents.script.ts (safe in-place update of live events).
 *
 * Only these fields are managed here: participationType, minTeamSize,
 * maxTeamSize, tagline, description, rules. Fields left undefined are not
 * changed. minTeamSize/maxTeamSize = null means "not applicable" (individual).
 *
 * Team sizes include the team creator (that is how registration counts them).
 * Where the rulebook gives no upper limit, MAX_TEAM_SIZE is used.
 */

import type { ParticipationType } from "@prisma/client";

/** Upper bound used when the rulebook says "no limit". Must match createTeam schema. */
export const MAX_TEAM_SIZE = 50;

export interface RulebookEventDetails {
  participationType?: ParticipationType;
  minTeamSize?: number | null;
  maxTeamSize?: number | null;
  tagline?: string;
  description?: string;
  rules: string[];
}

const QUIZ_RULES = [
  "Teams of up to 3 members.",
  "Two rounds: prelims, then finals. Eight teams from the prelims qualify for the finals.",
  "In the finals, the quiz master explains the rules before each round.",
  "Any unfair means leads to immediate disqualification.",
  "The quiz master's decision is final and binding.",
];

const QUIZ_SIZE = { participationType: "TEAM" as const, minTeamSize: 1, maxTeamSize: 3 };

const PAGEANT_RULES = [
  "Preliminary round: walk in an outfit of your choice, then give an introduction of about 1 minute. Judged on walk, outfit and personality.",
  "Final round: a walk choreographed by the Kashiyatra team with a 10-second pose, followed by a question round.",
  "You may wear different outfits for the prelims and the finals.",
  "Obscenity of any kind leads to immediate disqualification.",
  "Judging (final): Walk 30%, Outfit 30%, Personality 20%, Stage Presence & Overall 20%.",
];

export const RULEBOOK_EVENTS: Record<string, RulebookEventDetails> = {
  // ═══════════════════════════════════════════════════════════════════
  // ABHINAY
  // ═══════════════════════════════════════════════════════════════════
  rangmanch: {
    participationType: "TEAM",
    minTeamSize: 2,
    maxTeamSize: MAX_TEAM_SIZE,
    rules: [
      "Prelims: a 10-minute part of the play. Final: up to 70 minutes, starting and ending with an empty stage.",
      "5 minutes are given for stage setup and technical checks (lights and sound).",
      "The play can be in English, Hindi or bilingual. Short phrases in other languages are allowed.",
      "No restriction on team size. Teams may have one member each for lights, sound and spot, plus up to 3 backstage helpers (names to be given at registration).",
      "No inappropriate content or vulgarity. No spillage on stage.",
      "Slots are given first-come, first-served in order of registration.",
      "Judging: Script & Direction 35%, Acting 35%, Lights & Music 15%, Creativity & Stage Design 10%, Overall Impact 5%.",
    ],
  },
  asmita: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Only one performer on stage. Up to 4 backstage helpers for lights and sound.",
      "Time limit: 4-10 minutes, plus 3 minutes for technical checks. Points are deducted for exceeding the time limit.",
      "The act can be in English, Hindi or bilingual.",
      "No fluids, live animals, flames, heavy objects or anything that may damage the stage. No spillage.",
      "No inappropriate content or vulgarity.",
      "Judging: Script & Direction 25%, Acting 40%, Lights & Music 15%, Creativity & Overall Impact 20%.",
    ],
  },
  hullad: {
    participationType: "TEAM",
    minTeamSize: 10,
    maxTeamSize: 30,
    rules: [
      "Team size: 10-30, including music accompanists. Only registered members may perform.",
      "Email a synopsis (max 100 words) and production list to Events-kashiyatra@itbhu.ac.in with the subject \"HULLAD College_name-Play_name\" before the deadline.",
      "Time limit: 15-30 minutes. Points are deducted for exceeding it.",
      "Performed at an open-air venue with the audience all around. No electrical appliances.",
      "Live music only; teams bring their own instruments.",
      "Hindi, English or both; short passages in other languages are allowed.",
      "No fluids, animals, flames or heavy objects. Plagiarism or profanity leads to disqualification.",
      "Judging: Acting, Energy & Voice 40%, Script & Originality 20%, Direction 20%, Creativity & Overall Impact 20%.",
    ],
  },
  chestha: {
    participationType: "TEAM",
    minTeamSize: 3,
    maxTeamSize: 12,
    rules: [
      "Team size: 3-12, including backstage members and crew.",
      "Time limit: 5-12 minutes (empty stage to empty stage), plus 3 minutes for technical checks.",
      "No dialogues, lip-sync, voiceover or narration. Background music is allowed only without words or sounds of living beings.",
      "Props are discouraged (face paint and costumes do not count as props). No fluids or flames.",
      "Multiple scenes and blackouts are allowed. Obscene acts lead to disqualification.",
      "Judging: Screenplay, Story & Creativity 35%, Acting 35%, Lights & Music 15%, Overall Impact 15%.",
    ],
  },

  // ═══════════════════════════════════════════════════════════════════
  // BANDISH
  // ═══════════════════════════════════════════════════════════════════
  sur: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Time limit: prelims 4 minutes, finale 8 minutes (including sound check). Time starts when you enter the stage; say \"AMPS ON\" and \"AMPS OFF\".",
      "Hindustani (madhya/drut laya bandish or tarana) or Carnatic (kriti/keerthanam); both are judged together.",
      "Digital tanpura and digital tabla are provided. No other accompaniment.",
      "Perform a different composition in each round. Judges may ask for another song.",
      "Penalty: 10% per extra minute. Sound is stopped after 6 minutes (prelims) or 10 minutes (finale).",
      "Judging: Taal 30%, Sur 30%, Aalaap/Taans 20%, Creativity & Raag Presentation 20%.",
    ],
  },
  sanlayan: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    tagline: "Solo Percussion Instrumentals",
    rules: [
      "Solo percussion event, held in two rounds.",
      "Round 1: 7 minutes including setup (exceeding it means disqualification). A standard 5-piece drum kit is provided; bring any other instruments.",
      "Backing tracks, loopers, audio interfaces and pedals are allowed. A recorded track of your own instrument is not.",
      "Round 2: one-on-one face-off with three sections on provided backing tracks (a known track given a day before, a random-bpm metronome, and an unknown track).",
      "Say \"AMPS ON\" at the start and \"AMPS OFF\" at the end.",
      "Judging: Creativity 30%, Synchronisation 30%, Technical Skill 25%, Overall Impact 15%.",
    ],
  },
  kriti: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    description: "Perform a song you wrote and composed yourself, and win hearts with your own creation.",
    rules: [
      "Perform one self-written, self-composed song. Time limit: 10 minutes including sound check.",
      "Purely instrumental compositions are allowed, but songs with lyrics are preferred. Bring printed lyrics.",
      "Vocalists may use 1 accompanying instrument or play it themselves. No screaming or growling.",
      "Plagiarism lowers your score. Points are deducted for exceeding time, not memorising lyrics, or reading notations.",
      "Penalty: 10% per extra minute. Sound is stopped after 12 minutes.",
      "Judging: Sur 20%, Originality 15%, Creativity 15%, Composition 15%, Taal 15%, Arrangement 10%, Lyrics 10%.",
    ],
  },
  "swar-sangati": {
    participationType: "TEAM",
    minTeamSize: 4,
    maxTeamSize: 20,
    rules: [
      "One team per college, with 4-20 members.",
      "Time limit: 10 minutes including sound check. Penalty: 10% per extra minute; sound is stopped after 12 minutes.",
      "Up to two melodic instruments and one percussion instrument (tabla or dholak), arranged by the team. Up to 8 mics are provided.",
      "Mention the scale of the song at the start. Say \"AMPS ON\" and \"AMPS OFF\".",
      "Judging: Harmonies & Rhythm 30%, Dynamics & Pitch 30%, Song Selection 15%, Creativity 15%, Overall Impact 10%.",
    ],
  },
  raagsamar: {
    participationType: "TEAM",
    minTeamSize: 3,
    maxTeamSize: 10,
    rules: [
      "Team size: 3-10 members.",
      "Time limit: 12 minutes including sound check, counted from when the first member enters. Penalty: 10% per extra minute; sound is stopped after 15 minutes.",
      "A 5-piece drum kit is provided; bring other instruments. No electric instruments except bass and electric guitar (clean tone); keyboards on piano patch only.",
      "A medley, cover or group song is allowed. No pre-mixed samples.",
      "Judging: Synchronisation 30%, Individual Skill 25%, Song Selection 15%, Creativity 15%, Overall Impact 15%.",
    ],
  },
  ragascape: {
    participationType: "TEAM",
    minTeamSize: 1,
    maxTeamSize: 3,
    tagline: "Music Production",
    rules: [
      "Theme-based music production. Teams of up to 3 get 48 hours after the theme is announced.",
      "Track length: 2.5-5 minutes, built from scratch. AI-generated music leads to disqualification.",
      "No pre-made melodic or harmonic loops. Drum loops and sound effects are allowed.",
      "Basic mixing and mastering is required. Submit the WAV and project file, credits, and a signed declaration of no outside help.",
      "Be ready for a discussion round with the judges about your process.",
      "Penalty: 10% per minute over 5 minutes; major deduction beyond 8 minutes.",
      "Judging: Creativity & Originality 45%, Mixing & Mastering 20%, Arrangement 15%, Sound Selection 10%, Overall Impact 10%.",
    ],
  },

  // ═══════════════════════════════════════════════════════════════════
  // CROSSWINDZ
  // ═══════════════════════════════════════════════════════════════════
  auralis: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Light or Western music in any language.",
      "Only one accompanist (or play the instrument yourself). No karaoke or recorded tracks. Digital tanpura is allowed.",
      "Round 1: up to 4 minutes including sound check. The top 6 go to Round 2: up to 7 minutes.",
      "Penalty: 10% per extra minute. Sound is stopped after 6 minutes (Round 1) or 9 minutes (Round 2).",
      "Judging: Song Selection 30%, Sur 30%, Taal 20%, Creativity 10%, Overall Impact 10%.",
    ],
  },
  strumento: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Non-percussion instruments: strings, piano/keyboards, wind instruments and others.",
      "Round 1: play your own riffs/solos. Backing tracks, loopers, interfaces and pedals are allowed; a recorded track of the judged instrument is not. Over 7 minutes means disqualification.",
      "Round 2: one-on-one face-off, three 1-minute sections on provided backing tracks (known track given a day before, random metronome, unknown track). Loopers and interfaces are not allowed.",
      "Penalty: 10% per 10 seconds over a section.",
      "Judging: Creativity 30%, Synchronisation 30%, Technical Skill 25%, Overall Impact 15%.",
    ],
  },
  spitfire: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Time limit: 7 minutes including sound check. Backing track or metronome beat allowed.",
      "Lyrics must be original. Plagiarism costs 20% of points.",
      "Penalty: 10% per extra minute.",
      "Judging: Lyrical Brilliance 30%, Creativity 20%, Individual Skill 20%, Rhythm 20%, Overall Impact 10%.",
    ],
  },
  "box-blitz": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Time limit: 5 minutes including sound check. Say \"AMPS ON\" and \"AMPS OFF\".",
      "Penalty: 10% per extra minute. Sound is stopped after 12 minutes.",
      "Judging: Quality & Tightness 30%, Dynamics & Accuracy 30%, Beat Selection 15%, Creativity 15%, Overall Impact 10%.",
    ],
  },
  "battle-of-bands": {
    participationType: "TEAM",
    minTeamSize: 3,
    maxTeamSize: 15,
    rules: [
      "25 minutes including setup and sound check. 5% deduction per 30 seconds over; sound is stopped at 27 minutes.",
      "Any genre. At least 3 instruments on stage at all times; at most 15 people on stage.",
      "Sound must come from physical instruments. No virtual instruments, pre-recorded tracks or DAW looping. Virtual amps/plugins are allowed.",
      "Bring at least one cable per instrument; DI boxes are not provided. Share your band name before Kashiyatra.",
      "Judging: Synchronisation 30%, Technical Skill 20%, Song Selection 15%, Overall Impact 15%, Creativity 10%, Original Composition 10%.",
    ],
  },

  // ═══════════════════════════════════════════════════════════════════
  // ENQUIZTA
  // ═══════════════════════════════════════════════════════════════════
  "india-quiz": { ...QUIZ_SIZE, rules: QUIZ_RULES },
  "mela-quiz": { ...QUIZ_SIZE, rules: QUIZ_RULES },
  "general-quiz": { ...QUIZ_SIZE, rules: QUIZ_RULES },
  "sports-quiz": { ...QUIZ_SIZE, rules: QUIZ_RULES },
  "sci-biz-tech-quiz": { ...QUIZ_SIZE, rules: QUIZ_RULES },
  "food-quiz": { ...QUIZ_SIZE, rules: QUIZ_RULES },

  // ═══════════════════════════════════════════════════════════════════
  // MIRAGE
  // ═══════════════════════════════════════════════════════════════════
  "design-elegante": {
    participationType: "TEAM",
    minTeamSize: 8,
    maxTeamSize: MAX_TEAM_SIZE,
    rules: [
      "Open to students aged 15-26 from registered colleges and fashion institutes.",
      "At least 8 models, plus any number of designers. Members can be from different institutions.",
      "Choose any theme. Submit a hard-copy summary of the theme, collection, formation and music before the event.",
      "Send the edited audio as one .mp3 on Google Drive two days before (named MIRAGE-group/college-PRELIMS/FINAL).",
      "8-15 minutes on stage; exceeding it is penalised.",
      "Tell the organisers about props. No water, fire, pets or hazardous materials. Obscenity leads to disqualification.",
      "Judging: Costumes 40%, Ramp Walk & Choreography 35%, Stage Presence 15%, Theme Relevance 10%.",
    ],
  },
  "mr-ky": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: PAGEANT_RULES,
  },
  "miss-ky": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: PAGEANT_RULES,
  },
  "costume-design": {
    participationType: "TEAM",
    minTeamSize: 2,
    maxTeamSize: 7,
    rules: [
      "Team of 2-7 (1 model, the rest helpers). Theme: COSPLAY.",
      "1 to 3 entries per team; each entry is judged separately and presented on a model.",
      "Any raw material can be used and can be bought locally.",
      "Nothing may be thrown off the stage. No liquids, glitter, confetti or anything that leaves a mess. Obscenity leads to disqualification.",
      "Judging: Costume & Props 50%, Makeup & Hairstyling 30%, Materials Used 20%.",
    ],
  },

  // ═══════════════════════════════════════════════════════════════════
  // NATRAJ
  // ═══════════════════════════════════════════════════════════════════
  bliss: {
    participationType: "TEAM",
    minTeamSize: 5,
    maxTeamSize: 40,
    rules: [
      "Team size: 5-40, with 3-30 members on stage at any time. Mainly Western dance styles.",
      "Prelims: 3 minutes, a part of the final routine. Final: 5-12 minutes including setup and cleanup; 10 marks per 30 seconds over, audio cut after 18 minutes.",
      "Submit .mp3 tracks for both rounds on a pen drive at registration (BLISS-group/college-PRELIMS/FINAL).",
      "Props are allowed, but no fluids, flames, powders, colours, confetti or glass. No substitutions after registration.",
      "Discuss lights and smoke needs with organisers in advance. Obscenity leads to disqualification.",
      "Judging: Choreography 25%, Coordination 25%, Energy 15%, Stage Utilisation 15%, Creativity 10%, Overall Impact 10%.",
    ],
  },
  razzmatazz: {
    participationType: "TEAM",
    minTeamSize: 5,
    maxTeamSize: 15,
    rules: [
      "Team size: 5-15, with at most 15 on stage.",
      "Prelims: up to 3 minutes, a part of the final piece. Final: 5-10 minutes.",
      "Perform one of the listed folk or classical forms (e.g. Bhangra, Bihu, Garba, Ghoomar, Lavani, Kathak). Contact the coordinators before registering for any other form.",
      "Participants may sing during the performance.",
      "Judging: Choreography 25%, Coordination 25%, Energy 15%, Stage Utilisation 15%, Creativity 10%, Overall Impact 10%.",
    ],
  },
  "cut-a-rug": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "All Western dance styles are allowed.",
      "Three rounds: up to 1 minute (a part of your round-2 routine), then up to 4 minutes, then a one-on-one face-off to a random track given 5 minutes before.",
      "Props are allowed. No fluids, flames, powders, glass or colours.",
      "Submit your edited .mp3 on a pen drive at registration.",
    ],
  },
  ecstasy: {
    participationType: "DUO",
    minTeamSize: 2,
    maxTeamSize: 2,
    rules: [
      "Duet with no gender restriction. All dance forms are allowed.",
      "Prelims: 2 minutes. Final: 5 minutes of audio, 6 minutes including entry and exit.",
      "Submit both .mp3 tracks on a pen drive at registration (ECS-names-PRELIMS/FINAL).",
      "No water, fire, glass, powders, colours or confetti. Discuss lights and smoke needs in advance.",
      "Judging: Choreography 30%, Coordination 25%, Energy 20%, Overall Impact 15%, Creativity 10%.",
    ],
  },
  glitz: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Solo folk or classical dance only. Fusion with Western styles is discouraged.",
      "Prelims: up to 1 minute 30 seconds, a part of the final routine. Final: up to 10 minutes.",
      "Submit .mp3 tracks for both rounds on a pen drive at registration (GLT-name-PRELIMS/FINAL).",
      "No fluids, flames, powders, colours, confetti or glass. Obscenity leads to disqualification.",
      "Judging: Choreography 25%, Energy & Expressions 25%, Creativity 20%, Stage Utilisation 15%, Overall Impact 15%.",
    ],
  },
  "cypher-of-mobs": {
    participationType: "TEAM",
    minTeamSize: 5,
    maxTeamSize: 10,
    rules: [
      "5-10 dancers per crew. A face-off can be a solo, a duo or the whole crew.",
      "Knockout rounds only; the last two crews face off for the title.",
      "Street styles: locking, popping, house, breaking, krumping, waacking, stepping, voguing, electro, afro and hip hop.",
      "No props are provided. Leave the floor as you found it. Coordinators may restrict unsafe moves.",
    ],
  },

  // ═══════════════════════════════════════════════════════════════════
  // SAMWAAD
  // ═══════════════════════════════════════════════════════════════════
  scripturesque: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    description: "Write poetry or prose in English or Hindi on a topic given on the spot.",
    rules: [
      "Four sub-events, judged separately: English Poetry, English Prose, Hindi Poetry and Hindi Prose.",
      "Topics are given on the spot; you get 1.5 hours to write.",
      "Word limit: poetry 100-150 words, prose 800-1000 words.",
      "Plagiarism leads to disqualification.",
    ],
  },
  "whats-the-word": {
    participationType: "TEAM",
    minTeamSize: 2,
    maxTeamSize: 2,
    rules: [
      "Teams of 2 members.",
      "A questionnaire of word puzzles and riddles; 1 hour to solve it.",
    ],
  },
  "sir-speak-a-lot": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "English Poetry Slam and English Elocution are judged separately; enter either or both.",
      "Compose an original poem or speech on a theme of your choice. Up to 5 minutes.",
      "Plagiarism leads to immediate disqualification.",
      "Judging: Style & Diction 30%, Creativity 20%, Overall Impact 20%, Vocabulary 15%, Originality 15%.",
    ],
  },
  madhurima: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "प्रतियोगिता दो चरणों में होगी: पहले अपनी कविता thelitclub.iitbhu@gmail.com पर भेजें; चयनित रचनाकारों को मंच पर कविता वाचन के लिए बुलाया जाएगा।",
      "कविता वाचन का अधिकतम समय: 5 मिनट। हर प्रतिभागी केवल एक कविता भेज सकता है।",
      "कविता किसी भी विषय पर हो सकती है, किंतु स्वरचित होनी चाहिए।",
      "अश्लीलता, घृणा या अभद्रता पर प्रतियोगिता से निष्कासन। अंतिम परिणाम दूसरे चरण के आधार पर।",
    ],
  },
  battlefront: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    description: "Argue both sides in a Turncoat round, then go head to head in one-on-one debates.",
    rules: [
      "Stage 1 (Turncoat): speak 2 minutes for the motion, then 2 minutes against it. Judges may ask you to switch sides midway.",
      "Motions are chosen at random by the organising committee.",
      "The top 8 go to Stage 2: one-on-one debates, paired by Stage 1 scores.",
      "Judging (Turncoat): Quality of Arguments 40%, Adherence to Motion 40%, Flow 10%, Overall Impact 10%.",
    ],
  },
  "just-a-minute": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Individual event. Speak on the prompt without hesitation, repetition or deviation.",
      "Prelims have a dry round only; the finals add story and disconnect rounds.",
      "Scoring: +1 per second spoken, +3 per correct objection, -2 per incorrect objection.",
      "The JAM God's decision is final.",
    ],
  },
  "tark-sangat": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    description: "हिंदी वाद-विवाद: पहले टर्नकोट चरण, फिर एक-बनाम-एक मुकाबला।",
    rules: [
      "पहला चरण \"टर्नकोट\": 2 मिनट प्रस्ताव के पक्ष में, फिर 2 मिनट विपक्ष में। न्यायाधीश बीच में पक्ष बदलने को कह सकते हैं।",
      "प्रस्ताव आयोजन समिति द्वारा यादृच्छिक रूप से चुने जाएंगे।",
      "पहले चरण के आधार पर 8 प्रतिभागी एक-बनाम-एक वाद-विवाद के लिए चुने जाएंगे।",
      "Judging (Turncoat): Quality of Arguments 40%, Adherence to Motion 40%, Flow 10%, Overall Impact 10%.",
    ],
  },
  qissagoi: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "प्रतियोगिता दो चरणों में होगी: पहले अपनी कहानी thelitclub.iitbhu@gmail.com पर भेजें; चयनित प्रतिभागी मंच पर कहानी वाचन करेंगे।",
      "कहानी वाचन का अधिकतम समय: 8 मिनट। हर प्रतिभागी केवल एक कहानी भेज सकता है, जो स्वरचित हो।",
      "अश्लीलता, घृणा या अभद्रता पर प्रतियोगिता से निष्कासन।",
      "Judging: Style & Diction 30%, Creativity 20%, Overall Impact 20%, Vocabulary 15%, Originality 15%.",
    ],
  },
  "improv-comedy": {
    // Rulebook gives no team size: participation type and size are left unchanged.
    rules: [
      "Perform a spontaneous act in front of a live audience. Two rounds; a few participants go to the finals.",
      "English or Hindi; vernacular words may be used in jokes.",
      "No pre-recorded music or visual aids. Props are allowed but carry no weightage.",
      "Plagiarism leads to disqualification.",
      "Judging: Spontaneity 25%, Humour 20%, Relevance 20%, Judge-specific 20%, Confidence 15%.",
    ],
  },
  "jesters-court": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "A prepared stand-up set of 5 minutes, in Hindi, English or both.",
      "No pre-recorded music or visual aids. Props are allowed but carry no weightage. Mono-acting loses marks.",
      "Plagiarism leads to immediate disqualification.",
      "Judging: Humorous Content 30%, Delivery 30%, Stage Presence 20%, Overall Impact 20%.",
    ],
  },
  ashubhashan: {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "आपको एक चित्र दिया जाएगा: सोचने के लिए 1 मिनट, फिर हिंदी में 2 मिनट का वक्तव्य।",
      "वक्तव्य से किसी समुदाय, गुट या धर्म की भावनाओं को ठेस नहीं पहुँचनी चाहिए; मर्यादा भंग पर निष्कासन।",
      "Judging: Creativity & Content 35%, Style & Diction 20%, Overall Impact 20%, Vocabulary 15%, Spontaneity 10%.",
    ],
  },

  // ═══════════════════════════════════════════════════════════════════
  // TOOLIKA
  // ═══════════════════════════════════════════════════════════════════
  "fusion-frames": {
    participationType: "TEAM",
    minTeamSize: 3,
    maxTeamSize: 3,
    tagline: "Group Art Battle",
    rules: [
      "Teams of exactly 3 members (age 18-26). Open theme.",
      "Time limit: 4 hours. Create the artwork on four A4 cartridge sheets.",
      "Each member must use a different medium (pencil, charcoal, watercolour, acrylic, etc.).",
      "Sheets, pencils, charcoal and watercolours are provided; you may bring your own supplies.",
      "Write a 2-5 line concept description on the back of the combined artwork.",
      "Judging: Originality 25%, Composition 25%, Technique 20%, Presentation 20%, Concept 10%.",
    ],
  },
  "spoil-the-tees": {
    participationType: "TEAM",
    minTeamSize: 1,
    maxTeamSize: 3,
    rules: [
      "Teams of up to 3 members. Time limit: 3 hours. Theme given on the spot.",
      "Fabric colours, T-shirts and brushes are provided. No additional materials.",
      "Judging: Creativity 40%, Theme Relevance 30%, Visuality 30%.",
    ],
  },
  "skin-canvas": {
    participationType: "TEAM",
    minTeamSize: 1,
    maxTeamSize: 2,
    rules: [
      "Teams of up to 2 members. Time limit: 2 hours. Open theme: face painting, tattoo design or both.",
      "A4 sheet, poster colours, tissue paper and brushes are provided. Check with the coordinators before bringing your own materials.",
      "Judging: Creativity 35%, Skill & Detailing 30%, Uniqueness 20%, Presentation 15%.",
    ],
  },
  "vastra-shilp": {
    participationType: "TEAM",
    minTeamSize: 1,
    maxTeamSize: 4,
    rules: [
      "Teams of up to 4 members. Time limit: 4 hours. Theme given on the spot, plus a surprise element to blend into the costume.",
      "Coloured sheets, Fevicol and other materials are provided. No other material is allowed.",
      "Judging: Uniqueness 30%, Theme Relevance 30%, Appearance & Neatness 25%, Innovation & Utility 15%.",
    ],
  },
  "soap-carving": {
    participationType: "TEAM",
    minTeamSize: 1,
    maxTeamSize: 2,
    rules: [
      "Teams of up to 2 members. Time limit: 2 hours. Theme given on the spot.",
      "Cutters, soap and toothpicks are provided. No other material is allowed.",
      "Judging: Theme Representation 30%, Creativity 25%, Carving Skills 25%, Design Complexity 20%.",
    ],
  },
  "live-sketching": {
    participationType: "INDIVIDUAL",
    minTeamSize: null,
    maxTeamSize: null,
    rules: [
      "Individual event. Time limit: 4 hours. Sketch the scene in front of you.",
      "Graphite pencils, an off-white A3 sheet and a cardboard base are provided.",
      "No scale, and no phone, internet or photo references.",
      "Judging: Proportion & Perspective 35%, Composition 35%, Shading 30%.",
    ],
  },
  rangriti: {
    participationType: "TEAM",
    minTeamSize: 1,
    maxTeamSize: 3,
    rules: [
      "Teams of 1-3 members. Time limit: 3 hours. Theme given on the spot.",
      "Dry rangoli powders are provided. No own materials, adhesives or liquids.",
      "Work within your allotted area.",
    ],
  },
};
