import { GAME_FORMATS, GAME_NUMBER_MAX, GAME_NUMBER_MIN, type GameFormat } from "@partally/shared";
import type { Lang } from "../../../i18n";

/** 形式を選ぶパネルの並び（参加者が答える形式を先に、結果入力を最後に。ドボン・多数決は選択肢から選ぶクイズの隣） */
const ORDER_RANK: Partial<Record<GameFormat, number>> = { quiz: 0, dobon: 1, majority: 2, challenge: 98, result: 99 };
export const FORMAT_ORDER: GameFormat[] = [...GAME_FORMATS].sort(
  (a, b) => (ORDER_RANK[a] ?? 50) - (ORDER_RANK[b] ?? 50) || GAME_FORMATS.indexOf(a) - GAME_FORMATS.indexOf(b),
);

/** 形式のアイコン（形式を選ぶパネルとカードに出す） */
export const FORMAT_ICON: Record<GameFormat, string> = {
  quiz: "❓",
  dobon: "💣",
  majority: "⚖️",
  number: "🔢",
  vote: "🗳️",
  keyword: "🔑",
  lottery: "🎲",
  challenge: "🎤",
  result: "🏆",
};

interface FormatText {
  summary: string;
  about: string;
  name: string;
  descriptionLabel: string;
  description: string;
  imageLabel: string;
  note: string;
}

/** 形式ごとの、作る画面の案内（summary は形式を選ぶパネルの一言）。英語は FORMAT_TEXT_EN */
export function formatText(format: GameFormat, lang: Lang): FormatText {
  return (lang === "en" ? FORMAT_TEXT_EN : FORMAT_TEXT)[format];
}

const FORMAT_TEXT: Record<GameFormat, FormatText> = {
  quiz: {
    summary: "選択肢から選ぶ",
    about: "参加者がスマホで選択肢から選び、選んだ答えの点数が入ります",
    name: "例: 第 1 問",
    descriptionLabel: "問題文",
    description: "例: 幹事の出身地は？",
    imageLabel: "問題の画像（任意）",
    note: "正解は 10 点、惜しい答えは 5 点のように、選択肢ごとに点数を決められます。参加者には点数は見せません。",
  },
  dobon: {
    summary: "当たりを全部選ぶ",
    about:
      "参加者が選択肢をいくつでも選び、当たりだけなら選んだ点数の合計、外れを 1 つでも選ぶと 0 点（ドボン）になります",
    name: "例: 今月誕生日の人は？",
    descriptionLabel: "問題文",
    description: "例: この中から、今月誕生日の人を全員選んでください",
    imageLabel: "問題の画像（任意）",
    note: "点数を 0 にした選択肢が外れです。当たりの選択肢には、それぞれ点数を決めます（当たりを多く選ぶほど点数が増えます）。参加者には点数と、どれが外れかは見せません。",
  },
  majority: {
    summary: "多数派・少数派を当てる",
    about:
      "参加者が選択肢から 1 つ選び、終了したときに票の最も多い選択肢を選んだ人に多数派の点数、最も少ない選択肢を選んだ人に少数派の点数が入ります",
    name: "例: 犬派？猫派？",
    descriptionLabel: "問題文",
    description: "例: 多いと思う方を選んでください",
    imageLabel: "問題の画像（任意）",
    note: "同じ票数の選択肢は、どれも多数派（少数派）になります。誰も選ばなかった選択肢も数えるので、0 票の選択肢があれば少数派には誰にも点が入りません。すべての選択肢が同じ票数なら引き分けで、誰にも点が入りません。点数と途中の票数は参加者には見せません。",
  },
  number: {
    summary: "数を予想する",
    about: `参加者が数（${GAME_NUMBER_MIN}〜${GAME_NUMBER_MAX}）を予想し、正解に近い順の順位で点数が入ります`,
    name: "例: 瓶の中の飴の数",
    descriptionLabel: "問題文",
    description: "例: 瓶の中に飴は何個入っている？",
    imageLabel: "問題の画像（任意）",
    note: "正解に近い順に順位を付け、順位が入る範囲の点数が入ります（同じだけ離れた人は同じ順位。どの範囲にも入らない順位は 0 点）。点数と正解の数は参加者には見せません。",
  },
  vote: {
    summary: "1 人に投票する",
    about: "参加者が全員の中から 1 人に投票し、票の多い順の順位で選ばれた人に点数が入ります",
    name: "例: 今日の MVP",
    descriptionLabel: "説明（任意）",
    description: "例: 今日いちばん盛り上げた人に投票してください",
    imageLabel: "画像（任意）",
    note: "票の多い順に順位を付け、選ばれた人に順位が入る範囲の点数が入ります（同じ票数は同じ順位。0 票の人とどの範囲にも入らない順位は 0 点）。自分と、紐づけを解除した人には投票できません。点数と、誰が誰に投票したかは参加者には見せません。",
  },
  keyword: {
    summary: "見つけた言葉を入れる",
    about: "会場で見つけた合言葉を参加者が入れ、正解した順（先着順）で点数が入ります",
    name: "例: 宝探し",
    descriptionLabel: "説明（任意）",
    description: "例: 会場のどこかに合言葉が隠れています。見つけたら入れてください",
    imageLabel: "画像（任意）",
    note: "正解した順に番号を付け、番号が入る範囲の点数が入ります（どの範囲にも入らない番号は 0 点）。全角・半角、大文字・小文字、カタカナ・ひらがな、空白の違いは同じ言葉として扱います。それ以外の言い方（花火・fireworks など）も正解にしたいときは「別の正解」に入れます。答えられる回数を決めると、不正解でその回数を使い切った人は「はずれ」になり、もう送れません（正解を送った回も 1 回に数えます）。点数と合言葉は参加者には見せません。",
  },
  lottery: {
    summary: "参加して抽選",
    about: "参加者が「参加する」を押し、終了したときにアプリが無作為に決めた順番で点数が入ります",
    name: "例: ラッキー賞",
    descriptionLabel: "説明（任意）",
    description: "例: 参加ボタンを押した人の中から、抽選で 5 名にポイントをプレゼント",
    imageLabel: "画像（任意）",
    note: "終了したときに、参加した人の順番を無作為に決めて保存し、順番が入る範囲の点数が入ります（どの範囲にも入らない人は 0 点）。終了した後に範囲や点数を直しても、順番は変わりません。下書きに戻してやり直すと、引き直しになります。点数は参加者には見せません。",
  },
  challenge: {
    summary: "選ばれた 1 人が口頭で答える",
    about:
      "回答者をやりたい人が名乗り出て、幹事が 1 人選びます。口頭の答えを幹事が判定し、正解なら回答者、不正解なら観客の全員に点数が入ります",
    name: "例: 代表チャレンジ 第 1 問",
    descriptionLabel: "問題文（任意。回答者が決まってから見せます）",
    description: "例: この曲のタイトルは？",
    imageLabel: "問題の画像（任意。回答者が決まってから見せます）",
    note: "開始すると、回答者をやりたい人が「回答者として参加」を押します。希望者から 1 人を承認すると参加を締め切ります。「何もしなくても全員を観客にする」がオンなら、判定したときの登録者の全員（回答者を除く）が観客になります。オフなら、参加者は「観客として参加」も押せて、押した人と選ばれなかった希望者だけが観客になります。名前は開始したときから見えるので、問題の答えが分かる名前は付けないでください。点数は参加者には見せません。「1 問ずつ出す」で制限時間の無いラウンドにだけ入れられます。",
  },
  result: {
    summary: "幹事が結果を入れる",
    about: "じゃんけん大会などの結果で、枠（優勝など）ごとに人を選んで点数を付けます",
    name: "例: じゃんけん大会",
    descriptionLabel: "説明（任意）",
    description: "例: 負けた人は座ってください。最後まで残った人が優勝です",
    imageLabel: "画像（任意）",
    note: "枠は後から追加することもできます（枠が無いゲームは終了できません）。人は、保存した後に枠ごとの「人を選ぶ」で選びます。枠を削除すると、その枠で選んだ人も外れます。枠の点数は参加者には見せません。",
  },
};

const FORMAT_TEXT_EN: Record<GameFormat, FormatText> = {
  quiz: {
    summary: "Pick an answer",
    about: "Participants pick an answer on their phones, and get the points of the answer they picked",
    name: "e.g. Question 1",
    descriptionLabel: "Question",
    description: "e.g. Where is the organizer from?",
    imageLabel: "Question image (optional)",
    note: "You can set points for each answer, such as 10 for the right one and 5 for a close one. Participants don’t see the points.",
  },
  dobon: {
    summary: "Pick all the hits",
    about:
      "Participants pick as many answers as they like. Picking only hits gives the total of their points; picking even one miss gives 0 (bust)",
    name: "e.g. Whose birthday is this month?",
    descriptionLabel: "Question",
    description: "e.g. Pick everyone whose birthday is this month",
    imageLabel: "Question image (optional)",
    note: "Answers with 0 points are misses. Set points for each hit (the more hits picked, the more points). Participants don’t see the points or which answers are misses.",
  },
  majority: {
    summary: "Side with the majority or minority",
    about:
      "Participants pick one answer. When it ends, people who picked the answer with the most votes get the majority points, and people who picked the one with the fewest get the minority points",
    name: "e.g. Dogs or cats?",
    descriptionLabel: "Question",
    description: "e.g. Pick the one you think most people will pick",
    imageLabel: "Question image (optional)",
    note: "Answers with the same number of votes are all majority (or minority). Answers nobody picked count too, so if one has 0 votes, nobody gets the minority points. If every answer has the same number of votes, it’s a tie and nobody gets points. Participants don’t see the points or the votes so far.",
  },
  number: {
    summary: "Guess a number",
    about: `Participants guess a number (${GAME_NUMBER_MIN}–${GAME_NUMBER_MAX}), and get points by how close they are to the answer`,
    name: "e.g. Candies in the jar",
    descriptionLabel: "Question",
    description: "e.g. How many candies are in the jar?",
    imageLabel: "Question image (optional)",
    note: "Guesses are ranked by how close they are, and each rank range gets its points (equal distances share a rank; ranks outside every range get 0). Participants don’t see the points or the correct number.",
  },
  vote: {
    summary: "Vote for one person",
    about: "Participants vote for one person, and the people voted for get points by vote ranking",
    name: "e.g. Today’s MVP",
    descriptionLabel: "Description (optional)",
    description: "e.g. Vote for the person who livened up the party the most",
    imageLabel: "Image (optional)",
    note: "People are ranked by votes, and each rank range gets its points (equal votes share a rank; people with 0 votes and ranks outside every range get 0). Participants can’t vote for themselves or unlinked people. Participants don’t see the points or who voted for whom.",
  },
  keyword: {
    summary: "Enter a found word",
    about: "Participants enter a keyword hidden at the venue, and get points in the order they answer correctly",
    name: "e.g. Treasure hunt",
    descriptionLabel: "Description (optional)",
    description: "e.g. A keyword is hidden somewhere in the venue. Enter it when you find it",
    imageLabel: "Image (optional)",
    note: "Correct answers are numbered in order, and each range gets its points (numbers outside every range get 0). Full-/half-width, upper/lower case, katakana/hiragana and spaces are treated as the same. To accept other wordings too, add them as other correct answers. If you set the tries per person, people who use them all up without the right answer are out and can’t send again (the try with the right answer counts too). Participants don’t see the points or the keyword.",
  },
  lottery: {
    summary: "Enter and draw",
    about: "Participants tap “Enter”, and when you end it, the app draws a random order that decides the points",
    name: "e.g. Lucky prize",
    descriptionLabel: "Description (optional)",
    description: "e.g. 5 people who enter will win points in a draw",
    imageLabel: "Image (optional)",
    note: "When you end it, the entrants are put in a random order that is saved, and each range of the order gets its points (people outside every range get 0). Changing the ranges or points after ending doesn’t change the order. Returning it to draft and running it again redraws. Participants don’t see the points.",
  },
  challenge: {
    summary: "One person answers out loud",
    about:
      "Volunteers put themselves forward and you choose one responder. You judge the spoken answer: if correct, the responder gets points; if wrong, everyone in the audience does",
    name: "e.g. Challenge 1",
    descriptionLabel: "Question (optional; shown once the responder is chosen)",
    description: "e.g. What’s the title of this song?",
    imageLabel: "Question image (optional; shown once the responder is chosen)",
    note: "After you start it, anyone who wants to answer taps “Join as the responder”. Approving one volunteer closes entry. With “Everyone is in the audience without tapping” on, everyone registered when you judge (except the responder) is the audience. With it off, participants can also tap “Join the audience”, and only they and the other volunteers are the audience. The name is visible from the start, so don’t give the answer away in it. Participants don’t see the points. It can only be put in a one-at-a-time round without a time limit.",
  },
  result: {
    summary: "You enter the results",
    about:
      "For results like a rock-paper-scissors contest, choose people for each slot (winner, etc.) to give them points",
    name: "e.g. Rock-paper-scissors contest",
    descriptionLabel: "Description (optional)",
    description: "e.g. Sit down when you lose. The last one standing wins",
    imageLabel: "Image (optional)",
    note: "You can add slots later (a game with no slots can’t be ended). Choose people for each slot with “Choose people” after saving. Deleting a slot also removes the people chosen for it. Participants don’t see the slot points.",
  },
};
