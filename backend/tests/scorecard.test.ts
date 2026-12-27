import test from "node:test";
import assert from "node:assert/strict";
import {
  bucketForRuns,
  computeInningsScorecard,
  computeMatchScorecard,
  formatOvers,
  scorePrediction,
  type BallRecord,
} from "../src/services/scorecard.js";

function makeBall(overrides: Partial<BallRecord>): BallRecord {
  return {
    match_id: "demo",
    seq: 1,
    innings: 1,
    over_num: 1,
    ball_in_over: 1,
    is_legal: true,
    batsman: "Rohit Sharma",
    non_striker: "Yashasvi Jaiswal",
    bowler: "Mitchell Starc",
    runs_batter: 0,
    runs_extras: 0,
    extra_type: "none",
    is_wicket: false,
    wicket_type: null,
    commentary: null,
    ...overrides,
  };
}

test("formatOvers formats legal balls as overs.balls", () => {
  assert.equal(formatOvers(0), "0.0");
  assert.equal(formatOvers(5), "0.5");
  assert.equal(formatOvers(6), "1.0");
  assert.equal(formatOvers(14), "2.2");
});

test("computeInningsScorecard counts legal balls only for overs and includes wides/no-balls in runs", () => {
  const balls: BallRecord[] = [
    makeBall({ seq: 1, runs_batter: 4 }),
    makeBall({ seq: 2, is_legal: false, extra_type: "wide", runs_extras: 1 }),
    makeBall({ seq: 3, runs_batter: 6 }),
    makeBall({ seq: 4, is_wicket: true, wicket_type: "bowled" }),
    makeBall({ seq: 5, runs_batter: 1 }),
    makeBall({ seq: 6, is_legal: false, extra_type: "no_ball", runs_batter: 2, runs_extras: 1 }),
    makeBall({ seq: 7, runs_batter: 0 }),
    makeBall({ seq: 8, runs_batter: 1 }),
  ];

  const card = computeInningsScorecard(balls, 1);
  assert.equal(card.runs, 16);
  assert.equal(card.wickets, 1);
  assert.equal(card.legalBalls, 6);
  assert.equal(card.overs, "1.0");
  assert.equal(card.runRate, "16.00");
});

test("scorePrediction awards 10 for exact bucket, 3 for adjacent, 0 otherwise", () => {
  assert.equal(bucketForRuns(0), "0-5");
  assert.equal(bucketForRuns(5), "0-5");
  assert.equal(bucketForRuns(6), "6-10");
  assert.equal(bucketForRuns(11), "11+");

  assert.equal(scorePrediction("0-5", 4), 10);
  assert.equal(scorePrediction("0-5", 8), 3);
  assert.equal(scorePrediction("0-5", 14), 0);
  assert.equal(scorePrediction("6-10", 12), 3);
  assert.equal(scorePrediction("11+", 15), 10);
});

test("computeMatchScorecard exposes both innings and active striker/bowler", () => {
  const balls: BallRecord[] = [
    makeBall({ seq: 1, innings: 1, runs_batter: 4, batsman: "Rohit Sharma", non_striker: "Yashasvi Jaiswal", bowler: "Mitchell Starc" }),
    makeBall({ seq: 2, innings: 2, runs_batter: 6, batsman: "Travis Head", non_striker: "Mitchell Marsh", bowler: "Jasprit Bumrah" }),
  ];

  const matchCard = computeMatchScorecard(balls, 2);
  assert.equal(matchCard.innings.length, 2);
  assert.equal(matchCard.current.innings, 2);
  assert.equal(matchCard.current.runs, 6);
  assert.equal(matchCard.striker, "Travis Head");
  assert.equal(matchCard.nonStriker, "Mitchell Marsh");
  assert.equal(matchCard.currentBowler, "Jasprit Bumrah");
});
