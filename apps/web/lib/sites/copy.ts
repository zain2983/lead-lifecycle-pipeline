/** The demo sites' text. The sensitive site's pages ask for nothing about anyone's health. */
export const SITE_COPY: Record<
  string,
  { intro: string; bookingLink: string; formTitle: string; bookingIntro: string }
> = {
  saas: {
    intro: "Quillmark sorts inbound leads so a sales team answers the right ones first.",
    bookingLink: "Book a demo",
    formTitle: "Ask for a walkthrough",
    bookingIntro: "Leave your details and we will suggest a time.",
  },
  rehab: {
    intro: "Harborlight Recovery. A private conversation, when you are ready.",
    bookingLink: "Choose a time to talk",
    formTitle: "Ask for a call back",
    bookingIntro: "Leave your details and someone will call you to agree a time.",
  },
};
