import { HeroScene } from "./HeroScene";
import { EXAMPLE } from "./homeCopy";
import styles from "./marketing.module.css";

/** Passes the example in as props, so the browser bundle holds none of the page's other wording. */
export function HeroExample() {
  return (
    <figure className={styles.example}>
      <HeroScene example={EXAMPLE} />
      <figcaption>{EXAMPLE.caption}</figcaption>
    </figure>
  );
}
