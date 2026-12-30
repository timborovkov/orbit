'use client';

import { Streamdown } from 'streamdown';

/** Written text as it reads. HTML and pictures in it are left out. */
export function MarkdownText({ children }: { children: string }) {
  return (
    <Streamdown
      mode="static"
      controls={false}
      skipHtml
      rehypePlugins={[]}
      disallowedElements={['img']}
    >
      {children}
    </Streamdown>
  );
}
