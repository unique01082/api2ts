import Mock from 'better-mock';

// better-mock passes placeholder arguments to `eval`, and examples come straight from the OpenAPI
// document. Every evaluation goes through `Handler.placeholder`, so arguments are vetted there:
// filtering the examples beforehand would miss placeholders assembled while a template expands.

const PLACEHOLDER = /\\*@[^@#%&()?\s]+(?:\((.*?)\))?/;

// Strings, numbers, booleans, null, undefined, and arrays/objects of those. There are no
// identifiers, parentheses, backticks, or assignments, so evaluating a match cannot run code.
const LITERAL_ARGS =
  /^(?:[\s\d,.:+\-[\]{}]|true|false|null|undefined|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")*$/;

const handler = (Mock as any).Handler;
if (typeof handler?.placeholder !== 'function') {
  throw new Error('Unsupported better-mock version: Handler.placeholder is missing');
}

const originalPlaceholder = handler.placeholder;

handler.placeholder = function placeholder(input, context, templateContext, options) {
  const source = String(input);
  const match = PLACEHOLDER.exec(source);
  const args = match?.[1];
  if (!args || LITERAL_ARGS.test(args)) {
    return originalPlaceholder.call(this, source, context, templateContext, options);
  }

  // Quote the arguments so they are only ever data. This matches better-mock's own fallback for
  // unquoted arguments such as `@date(yyyy-MM-dd)`.
  const quoted = args
    .split(/,\s*/)
    .map((arg) => JSON.stringify(arg))
    .join(', ');
  const safe = `${match[0].slice(0, -args.length - 1)}${quoted})`;

  // better-mock detects self-references by comparing the placeholder with the template value,
  // which no longer matches once the arguments are quoted.
  const isSelfReference =
    templateContext && Object.keys(templateContext).some((key) => templateContext[key] === source);
  const result = originalPlaceholder.call(
    this,
    safe,
    context,
    isSelfReference ? undefined : templateContext,
    options,
  );
  // Unknown placeholders are returned verbatim
  return result === safe ? source : result;
};

export default Mock;
