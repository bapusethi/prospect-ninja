"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { IconCheck } from "@/components/icons";
import type { EXAMPLE } from "./homeCopy";
import styles from "./marketing.module.css";

/** How long each stage stays before the next one, in ms. */
const HOLD = [2000, 4000, 2200, 4600];
const LAST = HOLD.length - 1;

/**
 * The hero's example: one prospect from search to accepted request. Every card
 * is always on screen and in normal flow; `data-stage` only changes which one is
 * active and what it says, so playing it never moves the layout.
 */
export function HeroScene({ example }: { example: typeof EXAMPLE }) {
  const { search, people, draft, waiting, accepted, stages } = example;
  const [stage, setStage] = useState(LAST);
  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(false);
  const scene = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !scene.current) {
      return;
    }
    setStage(0);
    setPlaying(true);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.2 });
    observer.observe(scene.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!playing || !visible) {
      return;
    }
    const timer = setTimeout(() => setStage((current) => (current === LAST ? 0 : current + 1)), HOLD[stage]);
    return () => clearTimeout(timer);
  }, [playing, visible, stage]);

  let word = 0;
  const words = (text: string) =>
    text.split(" ").map((part, position) => {
      const index = word++;
      return (
        <span key={index} className={styles.word} style={{ "--i": index } as CSSProperties}>
          {position > 0 ? " " : ""}
          {part}
        </span>
      );
    });

  return (
    <div ref={scene} className={styles.scene} data-stage={stage}>
      <div className={styles.layerSearch}>
        <div className={styles.paper}>
          <p className={styles.query}>{search.query}</p>
          {people.map((person, index) => (
            <div key={person.name} className={styles.person} data-match={index === 0}>
              <span className={styles.avatar} aria-hidden>
                {person.name[0]}
              </span>
              <div>
                <p className={styles.personName}>{person.name}</p>
                <p className={styles.small}>{person.role}</p>
              </div>
              <p className={styles.score}>{person.score}</p>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.layerDraft}>
        <div className={styles.paper}>
          <p className={styles.small}>{draft.label}</p>
          <p className={styles.message}>
            {words(draft.before)} <span className={styles.sourced}>{words(draft.sourced)}</span>{" "}
            {words(draft.after)}
          </p>
          <div className={styles.draftFoot}>
            <p className={styles.small}>
              <span className={styles.dot} aria-hidden />
              {draft.source}
            </p>
            <span className={`${styles.approve} ${styles.swap}`}>
              <span>Approve</span>
              <span>
                <IconCheck size={15} />
                Approved
              </span>
            </span>
          </div>
        </div>
      </div>

      <div className={styles.layerAccepted}>
        <div className={`${styles.paper} ${styles.accepted}`}>
          <span className={styles.pair} aria-hidden>
            <span className={styles.avatar}>You</span>
            <span className={styles.avatar}>{people[0].name[0]}</span>
          </span>
          <p className={styles.swap}>
            <span>{waiting}</span>
            <span>{accepted}</span>
          </p>
        </div>
      </div>

      <div className={styles.controls}>
        <div className={styles.stages} role="group" aria-label="Example, step by step">
          {stages.map((label, index) => (
            <button
              key={label}
              type="button"
              aria-current={index === stage ? "step" : undefined}
              data-done={index <= stage}
              onClick={() => {
                setPlaying(false);
                setStage(index);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={styles.play}
          aria-label={playing ? "Pause the example" : "Play the example"}
          onClick={() => setPlaying((value) => !value)}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden>
            {playing ? <path d="M3 2h2.6v10H3zM8.4 2H11v10H8.4z" /> : <path d="M3.5 1.8 12 7l-8.5 5.2z" />}
          </svg>
        </button>
      </div>
    </div>
  );
}
