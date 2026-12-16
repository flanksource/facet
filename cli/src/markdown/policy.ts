import matrix from './capabilities.json' with { type: 'json' };

export type MarkdownStyle = 'auto' | 'portable';
export type MarkdownFormat = 'gfm' | 'gfm-azure-devops';
export const markdownVersion = matrix.version;

export function markdownPolicy(format: MarkdownFormat, style: MarkdownStyle = 'auto') {
  const platform = format === 'gfm' ? 'github' : 'azure';
  return (key: keyof typeof matrix.features) => {
    const feature = matrix.features[key];
    return feature[platform] === 'supported' &&
      (style === 'auto' || Object.values(feature).every(value => value === 'supported'));
  };
}
