import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';
import oxlint from './.oxlintrc.json' with { type: 'json' };

// Keep the Obsidian policy and rules without an Oxlint equivalent in ESLint.
const migratedRules = Object.fromEntries(
	Object.keys(oxlint.rules).map((rule) => [
		rule.replace(/^typescript\//, '@typescript-eslint/'),
		'off',
	]),
);

export default [
	{
		ignores: [
			'node_modules/**',
			'coverage/**',
			'main.js',
			'marp-engine.cjs',
			'esbuild.config.mjs',
			'jest.config.js',
			'version-bump.mjs',
			'scripts/**',
			'tests/**',
		],
	},
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ['eslint.config.mjs', 'manifest.json'],
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json'],
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		files: ['**/*.ts'],
		rules: migratedRules,
	},
	{
		rules: {
			'obsidianmd/ui/sentence-case': 'off',
		},
	},
];
