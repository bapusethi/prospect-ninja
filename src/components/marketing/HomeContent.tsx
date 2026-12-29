import type { CSSProperties } from "react";
import { IconPlus } from "@/components/icons";
import { appUrl } from "@/config/marketing";
import { Backdrop } from "./Backdrop";
import { ButtonLink } from "./ButtonLink";
import { AUDIENCE_FIGURES, Conversation, STEP_FIGURES } from "./figures";
import { HeroExample } from "./HeroExample";
import { AUDIENCE, callToAction, LEAD, QUESTIONS, STEPS } from "./homeCopy";
import styles from "./marketing.module.css";
import { PenLine } from "./PenLine";
import { PricingCard } from "./PricingCard";
import { Reveal } from "./Reveal";
import { ScrollProgress } from "./ScrollProgress";

/**
 * WEB-1. `showPricing` is false while pricing is hidden: then nothing here names a price or pilot.
 *
 * Layout: every section is `.section` (one vertical rhythm) around `.wrap` (one
 * width), and places its columns on the same 12-column `.grid`.
 */
export function HomeContent({ showPricing }: { showPricing: boolean }) {
  const register = appUrl("/register");
  const cta = callToAction(showPricing);
  return (
    <>
      <Backdrop />
      <section className={styles.hero}>
        <div className={`${styles.wrap} ${styles.grid}`}>
          <div className={styles.heroText}>
            <h1 className={styles.headline}>
              Start <PenLine>real</PenLine> conversations with your first B2B customers
            </h1>
            <p className={styles.lead}>{LEAD}</p>
            <div className={styles.actions}>
              <ButtonLink href={register} size="large">
                {cta}
              </ButtonLink>
              <ButtonLink href="/#how-it-works" variant="secondary" size="large">
                See how it works
              </ButtonLink>
            </div>
          </div>
          <HeroExample />
        </div>
      </section>

      <section id="how-it-works" className={`${styles.section} ${styles.white}`}>
        <div className={styles.wrap}>
          <h2 className={`${styles.title} ${styles.centred}`}>How it works</h2>
          <ScrollProgress className={styles.body}>
            <ol className={styles.steps}>
              {STEPS.map((step, index) => {
                const Figure = STEP_FIGURES[index];
                return (
                  <Reveal as="li" key={step.title} delay={index * 90} className={styles.step}>
                    <div className={styles.stepFigure}>
                      <Figure />
                    </div>
                    <div className={styles.track} style={{ "--i": index } as CSSProperties} aria-hidden>
                      <span className={styles.segment} />
                      <span className={styles.node}>{index + 1}</span>
                      <span className={styles.segment} />
                    </div>
                    <div className={styles.stepCard}>
                      <h3>{step.title}</h3>
                      <p>{step.text}</p>
                    </div>
                  </Reveal>
                );
              })}
            </ol>
          </ScrollProgress>
        </div>
      </section>

      <section className={`${styles.section} ${styles.soft}`}>
        <div className={styles.wrap}>
          <h2 className={`${styles.title} ${styles.centred}`}>
            Built for <span className={styles.nowrap}>early-stage</span> B2B founders
          </h2>
          <dl className={`${styles.body} ${styles.thirds}`}>
            {AUDIENCE.map((item, index) => {
              const Figure = AUDIENCE_FIGURES[index];
              return (
                <Reveal key={item.title} delay={index * 90} className={styles.audienceItem}>
                  <dt>
                    <Figure />
                    {item.title}
                  </dt>
                  <dd>{item.text}</dd>
                </Reveal>
              );
            })}
          </dl>
        </div>
      </section>

      {showPricing ? (
        <section id="pricing" className={`${styles.section} ${styles.white}`}>
          <div className={styles.wrap}>
            <div className={styles.centred}>
              <h2 className={styles.title}>One simple plan</h2>
              <p className={styles.text}>Try it on a real campaign before you pay.</p>
            </div>
            <Reveal className={styles.body}>
              <PricingCard />
            </Reveal>
          </div>
        </section>
      ) : null}

      <section id="questions" className={`${styles.section} ${showPricing ? styles.soft : styles.white}`}>
        <div className={`${styles.wrap} ${styles.grid}`}>
          <div className={styles.questionsHead}>
            <h2 className={styles.title}>Questions founders ask</h2>
            <Conversation />
          </div>
          <Reveal className={styles.questions}>
            {QUESTIONS.map((item) => (
              <details key={item.question} className={styles.question}>
                <summary>
                  {item.question}
                  <IconPlus size={18} />
                </summary>
                <p>{item.answer}</p>
              </details>
            ))}
          </Reveal>
        </div>
      </section>

      <section className={`${styles.section} ${showPricing ? styles.white : styles.soft}`}>
        <Reveal className={`${styles.wrap} ${styles.centred}`}>
          <h2 className={styles.title}>
            Who do you want to talk to <PenLine>first?</PenLine>
          </h2>
          <p className={styles.text}>
            Describe them in a sentence or two, and review your first drafts before anything is sent.
          </p>
          <div className={`${styles.actions} ${styles.actionsCentred}`}>
            <ButtonLink href={register} size="large">
              {cta}
            </ButtonLink>
          </div>
        </Reveal>
      </section>
    </>
  );
}
