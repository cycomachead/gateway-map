/** Where the map's issues are filed. */
const REPO = 'https://github.com/cycomachead/gateway-map';
/** Browsers and GitHub both cut very long URLs short; past this the text is copied instead. */
const MAX_URL = 7500;

/**
 * Open a new GitHub issue carrying `body`, using an issue template from `.github/ISSUE_TEMPLATE/`
 * for its labels. Text too long for a URL is put on the clipboard instead, and the issue opens
 * asking for it to be pasted. Returns whether the text had to be copied.
 */
export function openIssue(opts: { template: string; title: string; body: string }): boolean {
  const url = (body: string) => `${REPO}/issues/new?template=${encodeURIComponent(opts.template)}&title=${encodeURIComponent(opts.title)}&body=${encodeURIComponent(body)}`;
  let href = url(opts.body);
  const copied = href.length > MAX_URL;
  if (copied) {
    void navigator.clipboard?.writeText(opts.body);
    href = url('(The text was too long for a link and has been copied to your clipboard: paste it here.)');
  }
  window.open(href, '_blank', 'noopener');
  return copied;
}

/** Who the map's corrections are mailed to. */
const MAIL_TO = 'ball@berkeley.edu';
const MAIL_SUBJECT = '[Gateway Map] Corrections';

/**
 * Open a new email, in a new window, carrying `content` (the corrections as text, or the markup
 * as JSON) under a line asking for it to be left alone. Text too long for a link is put on the
 * clipboard instead, to paste between the rules. Returns whether the text had to be copied.
 */
export function openEmail(content: string): boolean {
  const body = (text: string) => `Here are corrections from the website.\n\n(please do not edit below this line)\n----\n\n${text}\n\n----\n`;
  // mail wants CRLF line ends in a link
  const url = (text: string) => `mailto:${MAIL_TO}?subject=${encodeURIComponent(MAIL_SUBJECT)}&body=${encodeURIComponent(body(text).replace(/\r?\n/g, '\r\n'))}`;
  let href = url(content);
  const copied = href.length > MAX_URL;
  if (copied) {
    void navigator.clipboard?.writeText(content);
    href = url('(The text was too long for a link and has been copied to your clipboard: paste it here.)');
  }
  window.open(href, '_blank', 'noopener');
  return copied;
}
