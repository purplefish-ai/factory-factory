import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import {
  type ComponentPropsWithoutRef,
  createContext,
  isValidElement,
  lazy,
  memo,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { splitMarkdownBlocks } from '@/lib/markdown-blocks';
import { cn } from '@/lib/utils';

const MermaidDiagram = lazy(() => import('./mermaid-diagram'));

const REMARK_PLUGINS = [remarkGfm];

export type MarkdownVariant = 'default' | 'compact';

/** How HTML in the source renders: as literal text, or through GitHub's sanitizing schema. */
export type MarkdownHtml = 'literal' | 'sanitized';

type RehypePlugins = NonNullable<ComponentPropsWithoutRef<typeof ReactMarkdown>['rehypePlugins']>;

// Without rehype-raw, HTML in the source renders as literal text.
const HTML_REHYPE_PLUGINS = {
  literal: [],
  sanitized: [rehypeRaw, rehypeSanitize],
} satisfies Record<MarkdownHtml, RehypePlugins>;

// Every Markdown surface takes its typography from here instead of wrapping the
// renderer in its own `prose` classes.
const PROSE_CLASS_NAME =
  'prose prose-sm dark:prose-invert max-w-none min-w-0 overflow-hidden break-words text-sm [&_a]:break-all [&_li]:break-words [&_p]:break-words [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:block [&_table]:w-full [&_table]:overflow-x-auto';

const VARIANT_CLASS_NAMES = {
  // Transcripts and file previews: a relaxed reading rhythm.
  default: 'leading-loose',
  // Dense panels such as PR comments: small headings, tight blocks, ruled tables.
  compact:
    '[&_:is(h1,h2,h3,h4)]:mt-1 [&_:is(h1,h2,h3,h4)]:mb-0.5 [&_:is(h1,h2,h3,h4)]:text-sm [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(p,ul,ol)]:my-1 [&_table]:border-collapse [&_table]:text-xs [&_:is(th,td)]:border [&_:is(th,td)]:px-1 [&_:is(th,td)]:py-0.5 [&_pre]:text-xs [&_code]:text-xs [&_code]:break-all',
} satisfies Record<MarkdownVariant, string>;

// react-markdown percent-encodes backslashes, so `C:\repo` arrives as `C:%5Crepo`.
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:(?:[\\/]|%5C)/i;

/** Custom media renderers preserve navigation when nested in Markdown links. */
export const MarkdownLinkContext = createContext(false);

export interface MarkdownContentProps {
  content: string;
  streaming: boolean;
  components: NonNullable<ComponentPropsWithoutRef<typeof ReactMarkdown>['components']>;
  urlTransform: NonNullable<ComponentPropsWithoutRef<typeof ReactMarkdown>['urlTransform']>;
  rehypePlugins: RehypePlugins;
}

export interface BaseMarkdownRendererProps {
  content: string;
  /** Typography density. The renderer owns the `prose` classes. */
  variant?: MarkdownVariant;
  /** Literal by default; GitHub bodies embed HTML and need `sanitized`. */
  html?: MarkdownHtml;
  className?: string;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
  renderExternalLink?: (link: ReactElement<ComponentPropsWithoutRef<'a'>>) => ReactNode;
  /**
   * Content is still growing. Top-level blocks parse independently, so only the
   * changed tail block re-parses. Output matches the single-block render.
   */
  streaming?: boolean;
  renderImage?: (image: { src?: string; alt?: string; title?: string }) => ReactNode;
  /** Alternate parser sharing the same application components and URL policy. */
  renderContent?: (props: MarkdownContentProps) => ReactNode;
}

type MarkdownComponents = NonNullable<ComponentPropsWithoutRef<typeof ReactMarkdown>['components']>;

const MarkdownBlock = memo(function MarkdownBlock({
  content,
  components,
  urlTransform,
  rehypePlugins,
}: {
  content: string;
  components: MarkdownComponents;
  urlTransform: NonNullable<ComponentPropsWithoutRef<typeof ReactMarkdown>['urlTransform']>;
  rehypePlugins: RehypePlugins;
}) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={urlTransform}
    >
      {content}
    </ReactMarkdown>
  );
});

export const BaseMarkdownRenderer = memo(function BaseMarkdownRenderer({
  content,
  variant = 'default',
  html = 'literal',
  className,
  resolveWorkspaceFileLink,
  onWorkspaceFileLink,
  renderExternalLink,
  streaming = false,
  renderImage,
  renderContent,
}: BaseMarkdownRendererProps) {
  const rehypePlugins = HTML_REHYPE_PLUGINS[html];
  // Tab changes can replace the navigation callback. Keep renderer identities
  // stable so updating that callback does not remount/reanimate the reply.
  const workspaceFileHandler = useRef(onWorkspaceFileLink);
  useLayoutEffect(() => {
    workspaceFileHandler.current = onWorkspaceFileLink;
  }, [onWorkspaceFileLink]);
  const hasWorkspaceFileHandler = Boolean(onWorkspaceFileLink);
  // Memoize the markdown components to prevent recreating on every render
  const components = useMemo<MarkdownComponents>(
    () => ({
      ...(renderImage
        ? {
            img: ({ src, alt, title }: { src?: string; alt?: string; title?: string }) =>
              renderImage({ src, alt, title }),
          }
        : {}),
      // Override code rendering - in react-markdown v10, inline code is not wrapped in <pre>
      code: ({ className, children, ...props }: ComponentPropsWithoutRef<'code'>) => {
        // Check if this is a code block (has language class) or inline code
        const hasLanguage = className?.startsWith('language-');
        const language = className?.replace('language-', '');

        if (hasLanguage) {
          // Check if it's a Mermaid diagram
          if (language === 'mermaid') {
            return (
              <Suspense fallback={<pre className="my-4 overflow-x-auto">{children}</pre>}>
                <MermaidDiagram chart={String(children).trim()} />
              </Suspense>
            );
          }
          return (
            <code className={className} {...props}>
              {children}
            </code>
          );
        }
        // Inline code
        return (
          <code className="bg-muted px-1.5 py-0.5 rounded-md text-xs" {...props}>
            {children}
          </code>
        );
      },
      // Override pre for code blocks
      pre: ({ children, ...props }: ComponentPropsWithoutRef<'pre'>) => {
        // Check if the child is a Mermaid diagram
        const child = Array.isArray(children) ? children[0] : children;
        if (
          isValidElement<{ className?: string }>(child) &&
          typeof child.props.className === 'string' &&
          child.props.className.includes('language-mermaid')
        ) {
          return <>{children}</>;
        }
        return (
          <pre
            className="bg-muted text-foreground border border-border/70 p-3 rounded-md overflow-x-auto shadow-sm"
            {...props}
          >
            {children}
          </pre>
        );
      },
      // Override link rendering
      a: ({ href, children }: ComponentPropsWithoutRef<'a'>) => {
        const workspacePath = href ? resolveWorkspaceFileLink?.(href) : null;
        if (workspacePath && hasWorkspaceFileHandler) {
          return (
            <MarkdownLinkContext value={true}>
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  workspaceFileHandler.current?.(workspacePath);
                }}
                onAuxClick={(event) => {
                  if (event.button !== 1) {
                    return;
                  }

                  event.preventDefault();
                  workspaceFileHandler.current?.(workspacePath);
                }}
                className="text-primary underline hover:no-underline inline-flex items-center gap-0.5"
              >
                {children}
                <FileCodeIcon className="size-3 shrink-0" />
              </a>
            </MarkdownLinkContext>
          );
        }

        const link = (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline hover:no-underline inline-flex items-center gap-0.5"
          >
            {children}
            <ArrowSquareOutIcon className="size-3 shrink-0" />
          </a>
        );
        return (
          <MarkdownLinkContext value={true}>
            {renderExternalLink ? renderExternalLink(link) : link}
          </MarkdownLinkContext>
        );
      },
      // Override paragraph with comfortable spacing
      p: ({ children }: ComponentPropsWithoutRef<'p'>) => (
        <p className="mb-4 last:mb-0">{children}</p>
      ),
    }),
    [hasWorkspaceFileHandler, resolveWorkspaceFileLink, renderExternalLink, renderImage]
  );

  // Custom image renderers own source validation and local-path resolution.
  // Keep local file URLs and drive paths that the file link handler can open;
  // everything else, including `javascript:`, goes through the default.
  const urlTransform = useCallback(
    (url: string, key: string) =>
      (key === 'src' && renderImage) ||
      (key === 'href' &&
        hasWorkspaceFileHandler &&
        (WINDOWS_DRIVE_PATH.test(url) || /^file:\/\/\//i.test(url)) &&
        resolveWorkspaceFileLink?.(url))
        ? url
        : defaultUrlTransform(url),
    [hasWorkspaceFileHandler, resolveWorkspaceFileLink, renderImage]
  );

  const blocks = useMemo(() => {
    if (renderContent) {
      return [];
    }
    let start = 0;
    return (streaming ? splitMarkdownBlocks(content) : [content]).map((text) => {
      const block = { start, text };
      start += text.length;
      return block;
    });
  }, [content, streaming, renderContent]);

  return (
    <div className={cn(PROSE_CLASS_NAME, VARIANT_CLASS_NAMES[variant], className)}>
      {renderContent?.({ content, streaming, components, urlTransform, rehypePlugins }) ??
        blocks.map(({ start, text }) => (
          // Earlier blocks keep their start offsets as the tail grows, so they stay memoized.
          <MarkdownBlock
            key={start}
            content={text}
            components={components}
            urlTransform={urlTransform}
            rehypePlugins={rehypePlugins}
          />
        ))}
    </div>
  );
});
