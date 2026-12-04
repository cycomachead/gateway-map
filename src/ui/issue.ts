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
