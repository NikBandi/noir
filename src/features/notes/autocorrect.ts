/**
 * Autocorrect data + helpers. TYPOS is a curated map of common typing mistakes and missing apostrophes
 * (keys lowercase). Entries that are real English words ("its", "were", "ill", "lets", "well") are left out
 * on purpose; "cant" and "wont" are in, as on macOS, because in notes they're nearly always meant as can't / won't.
 */

export const TYPOS: Readonly<Record<string, string>> = {
  // pronoun "I" and its contractions
  i: "I", im: "I'm", "i'm": "I'm", ive: "I've", "i've": "I've", "i'll": "I'll", "i'd": "I'd",
  // missing apostrophes
  dont: "don't", doesnt: "doesn't", didnt: "didn't", isnt: "isn't", wasnt: "wasn't", arent: "aren't",
  werent: "weren't", cant: "can't", wont: "won't", couldnt: "couldn't", wouldnt: "wouldn't",
  shouldnt: "shouldn't", havent: "haven't", hasnt: "hasn't", hadnt: "hadn't", mustnt: "mustn't",
  neednt: "needn't", youre: "you're", theyre: "they're", thats: "that's", whats: "what's",
  theres: "there's", heres: "here's", wheres: "where's", whos: "who's", hows: "how's", youve: "you've",
  weve: "we've", theyve: "they've", youll: "you'll", theyll: "they'll", itll: "it'll", youd: "you'd",
  theyd: "they'd", shouldve: "should've", wouldve: "would've", couldve: "could've", mightve: "might've",
  // transpositions and slips
  teh: "the", hte: "the", tteh: "the", adn: "and", nad: "and", anf: "and", taht: "that", thta: "that",
  tihs: "this", thsi: "this", wiht: "with", whihc: "which", wich: "which", whcih: "which",
  waht: "what", whta: "what", wehn: "when", wnat: "want", jsut: "just", knwo: "know", konw: "know",
  nto: "not", yuo: "you", yoru: "your", tehy: "they", tehre: "there", thier: "their", ahve: "have",
  hvae: "have", coudl: "could", cuold: "could", woudl: "would", shoudl: "should", abotu: "about",
  aslo: "also", alos: "also", agian: "again", becuase: "because", becasue: "because", beacuse: "because",
  bceause: "because", beign: "being", bieng: "being", peopel: "people", poeple: "people", somthing: "something",
  soemthing: "something", sometihng: "something", thign: "thing", thnig: "thing", thigns: "things",
  wroking: "working", yera: "year", realy: "really", probaly: "probably", finaly: "finally",
  // misspellings
  recieve: "receive", recieved: "received", recieving: "receiving", reciept: "receipt", beleive: "believe",
  belive: "believe", beleif: "belief", wierd: "weird", freind: "friend", freinds: "friends", untill: "until",
  alot: "a lot", noone: "no one", seperate: "separate", seperately: "separately", definately: "definitely",
  definatly: "definitely", definetly: "definitely", occured: "occurred", occuring: "occurring",
  occurence: "occurrence", occurance: "occurrence", accomodate: "accommodate", acheive: "achieve",
  acheived: "achieved", adress: "address", alredy: "already", allready: "already", anwser: "answer",
  aquire: "acquire", arguement: "argument", arround: "around", basicly: "basically", begining: "beginning",
  buisness: "business", busness: "business", calender: "calendar", catagory: "category", cemetary: "cemetery",
  cieling: "ceiling", collegue: "colleague", comming: "coming", commitee: "committee", comittee: "committee",
  completly: "completely", concious: "conscious", curiousity: "curiosity", diffrent: "different",
  differnt: "different", dilema: "dilemma", disapear: "disappear", dissapoint: "disappoint",
  embarass: "embarrass", enought: "enough", enviroment: "environment", excercise: "exercise",
  existance: "existence", experiance: "experience", familar: "familiar", foriegn: "foreign", fourty: "forty",
  foward: "forward", goverment: "government", grammer: "grammar", garantee: "guarantee", gaurd: "guard",
  happend: "happened", hapened: "happened", harrass: "harass", heirarchy: "hierarchy", hieght: "height",
  imediately: "immediately", immediatly: "immediately", incidently: "incidentally",
  independant: "independent", inteligent: "intelligent", intresting: "interesting",
  interesing: "interesting", interupt: "interrupt", irrelevent: "irrelevant", knowlege: "knowledge",
  knowledgable: "knowledgeable", lenght: "length", liason: "liaison", libary: "library", lisence: "license",
  maintainance: "maintenance", managment: "management", millenium: "millennium", mispell: "misspell",
  neccessary: "necessary", necesary: "necessary", neice: "niece", nieghbor: "neighbor", noticable: "noticeable",
  ocasion: "occasion", occassion: "occasion", oppurtunity: "opportunity", paralel: "parallel",
  parliment: "parliament", particulary: "particularly", peice: "piece", persistant: "persistent",
  persue: "pursue", posession: "possession", posible: "possible", prefered: "preferred", presense: "presence",
  privelege: "privilege", publically: "publicly", questionaire: "questionnaire", recomend: "recommend",
  reccommend: "recommend", refered: "referred", relevent: "relevant", religous: "religious",
  remeber: "remember", rember: "remember", resistence: "resistance", responsability: "responsibility",
  restaraunt: "restaurant", resturant: "restaurant", rythm: "rhythm", scedule: "schedule",
  schedual: "schedule", sentance: "sentence", sieze: "seize", similiar: "similar", sincerly: "sincerely",
  speach: "speech", sucess: "success", succesful: "successful", succesfully: "successfully",
  supress: "suppress", suprise: "surprise", temperture: "temperature", threshhold: "threshold",
  tommorow: "tomorrow", tomorow: "tomorrow", tommorrow: "tomorrow", tounge: "tongue", truely: "truly",
  twelth: "twelfth", wether: "whether", writting: "writing", writen: "written", yeild: "yield",
};

/** Give `replacement` the casing pattern of `original` (Title, UPPER, lower). Fixed-case entries ("I'm") keep theirs. */
export function matchCase(original: string, replacement: string): string {
  const letters = original.replace(/[^\p{L}]/gu, "");
  if (letters.length > 1 && letters === letters.toUpperCase()) return replacement.toUpperCase();
  if (replacement !== replacement.toLowerCase()) return replacement;
  if (original[0] && original[0] !== original[0].toLowerCase()) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

/** Curated correction for a word, cased like the original, or null. */
export function typoFix(word: string): string | null {
  const hit = TYPOS[word.toLowerCase().replace(/’/g, "'")];
  if (!hit) return null;
  const fixed = matchCase(word, hit);
  return fixed === word ? null : fixed;
}

/** Optimal string alignment distance (Levenshtein + adjacent transpositions), capped: returns cap+1 past it. */
export function editDistance(a: string, b: string, cap = 2): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
