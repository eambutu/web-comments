import type postcss from 'postcss';

// Style is serialized as HTML raw text and sanitized again in the saved frame, where
// DOMPurify drops a style element whose text looks like markup ("<" before a letter,
// "/" or "!"). Range media queries such as (width<=1440px) or (400px<width) must keep
// working, so separate their operators with a space, and escape the character
// everywhere else (strings, comments, selectors), where \3c means the same thing.
export function styleText(root:ReturnType<typeof postcss.parse>) {
  root.walkAtRules(rule=>{ rule.params=rule.params.replace(/<(?=[/\w!])/g,'< '); });
  return root.toString().replace(/<(?=[/\w!])/g,'\\3c ');
}
