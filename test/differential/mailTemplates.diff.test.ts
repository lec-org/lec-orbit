import { describe, it } from 'bun:test';
import {
  assertSameValue,
  captureStep,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/** 差分测试：shared/mailTemplates 旧实现 vs 当前实现。 */
type Step = (mod: any) => unknown;

function createSteps(): Step[] {
  return [
    (m) => ({
      urls: [
        '', 'https://example.com', 'http://a.b/c?x=1', 'HTTP://EXAMPLE.COM', 'javascript:alert(1)',
        'data:text/plain,hi', '/relative', '//host/path', 'ftp://x', 'not a url',
      ].map((value) => [value, m.isAbsoluteMailUrl(value)]),
      links: [
        'https://example.invalid/join', '{{baseUrl}}', '{{ baseUrl }}/join?code={{ code }}#details',
        '{{baseUrl}}?code={{code}}', 'https://{{host}}/join/{{code}}', '', '/join?code={{code}}',
        '//{{host}}/join', 'javascript:{{code}}', 'data:text/plain,{{code}}', '{{}}/join',
        'mailto:{{email}}', '{{base}}x', 'http://{{port}}/x',
      ].map((href) => [href, m.isValidMailLink(href)]),
    }),

    (m) => ({
      themes: Object.keys(m.MAIL_BANNER_THEMES),
      themeEntries: Object.entries(m.MAIL_BANNER_THEMES),
      disclaimer: m.DEFAULT_DISCLAIMER,
      gradients: [
        'linear-gradient(125deg, #18c8c5, #1677ff 40%, rgba(1, 2, 3, 0.5))',
        'linear-gradient(to right, #fff, #000)',
        'radial-gradient(circle, #abcdef, #123456)',
        'linear-gradient(90deg, #18c8c5 0%, rgb(255, 0, 0) 100%)',
        'invalid',
        '',
      ].map((expr) => [expr, m.extractColorsFromGradient(expr), m.extractGradientAngle(expr)]),
      validThemes: [
        'ocean', 'cobalt', 'emerald', 'slate', 'amber', 'custom', 'linear-gradient(90deg, #fff, #000)',
        'bad theme', '', 'red', 'linear-gradient(90deg, #fff)', '#fff',
      ].map((theme) => [theme, m.isValidBannerThemeValue(theme), m.resolveMailBannerPaint(theme)]),
    }),

    (m) => {
      const templates = m.SYSTEM_MAIL_TEMPLATES;
      const sample = templates.map((tpl: any) => {
        const preview = m.renderTemplatePreview(tpl, {}, { useSampleFallback: true });
        const noFallback = m.renderTemplatePreview(tpl, {}, { useSampleFallback: false });
        return {
          code: tpl.code,
          id: tpl.id,
          requiredFields: tpl.requiredFields,
          optionalFields: tpl.optionalFields,
          sampleVars: tpl.sampleVars,
          preview,
          noFallback,
          refs: m.extractReferencedVariableKeys(tpl),
          rich: m.isRichHtmlBody(tpl.bodyTemplate),
        };
      });
      return {
        count: templates.length,
        codes: templates.map((t: any) => t.code),
        sample,
      };
    },

    (m) => {
      const offer = m.SYSTEM_MAIL_TEMPLATES.find((t: any) => t.code === 'recruit-offer');
      const interview = m.SYSTEM_MAIL_TEMPLATES.find((t: any) => t.code === 'recruit-interview');
      const preview = m.renderTemplatePreview(offer, {
        candidateName: '<script>alert(1)</script>张同学',
        season: '2026 春招',
        track: '前端方向',
        reportTime: '2026-09-10 19:00',
        reportLocation: '明理楼 C301',
        qqGroup: '123456789',
        confirmUrl: 'javascript:alert(1)',
      }, { useSampleFallback: true });
      const editorHtml = m.bodyTemplateToEditorHtml(offer.bodyTemplate);
      const roundTrip = m.isRichHtmlBody(editorHtml);
      const subjectHtml = m.subjectTemplateToEditorHtml(offer.subjectTemplate);
      const subjectBack = m.editorHtmlToSubjectTemplate(subjectHtml);
      const varsForms = [
        m.buildServerVarsForTemplate(offer, { season: '2026 秋招', track: '默认前端方向', reportTime: '2026-10-08 19:30' }, '李同学', { extra1: 'AI 工程方向', extra2: '请携带笔记本电脑' }),
        m.buildServerVarsForTemplate(offer, { season: '2026 秋招', track: '默认方向' }, '王同学', { mappedVars: { track: '后端方向', reportTime: '周六 14:00', reportLocation: '明理楼 B305' } }),
        m.buildServerVarsForTemplate(offer, { season: '默认批次', track: '默认方向' }, '陈同学', { mappingMode: 'header', extra1: 'x', extra2: 'y', mappedVars: { track: '全栈开发方向' } }),
        m.mergeTemplateVariableValues(interview, { season: '默认批次', stage: '默认环节' }, '李同学', { mappingMode: 'positional', extra1: '技术一面', extra2: '周六 14:00' }),
      ];
      return {
        preview,
        editorHtml,
        roundTrip,
        subjectHtml,
        subjectBack,
        varsForms,
        blank: m.createBlankTemplateDraft(),
      };
    },

    (m) => {
      const patterns = [
        'Hello {{name}}, your code is {{ code }}',
        '{{#if vip}}VIP {{name}}{{/if}}',
        '{{#unless hidden}}Visible {{a}}{{/unless}}',
        '',
        '<p>Hi <span data-mail-var="name">{{name}}</span> &amp; welcome</p>',
        '<div data-mail-block="info-row"></div>',
      ];
      return {
        refs: patterns.map((p) => [p, m.extractReferencedVariableKeys({ bannerSubtitle: p, bannerSlogan: '', subjectTemplate: p, bodyTemplate: p, infoRows: [{ label: '', value: p }], signature: '' })]),
        rich: patterns.map((p) => [p, m.isRichHtmlBody(p)]),
        subjectRoundTrip: [
          '{{name}} 你好', 'plain subject', '<b>x</b>', 'a &amp; b {{ code }}',
        ].map((subject) => {
          const html = m.subjectTemplateToEditorHtml(subject);
          return [subject, html, m.editorHtmlToSubjectTemplate(html)];
        }),
      };
    },
  ];
}

function runScenario(mod: any): StepOutcome[] {
  const outcomes: StepOutcome[] = [];
  for (const step of createSteps()) outcomes.push(captureStep(() => normalizeValue(step(mod))));
  return outcomes;
}

describe('差分：shared/mailTemplates 固定特征场景', () => {
  it('链接校验、横幅解析、系统模板、预览与变量合并与旧实现一致', async () => {
    const legacy = await import('./legacy/mailTemplates.legacy');
    const current = await import('../../src/shared/mailTemplates');
    assertSameValue(runScenario(legacy), runScenario(current), 'shared/mailTemplates 固定场景输出');
  });
});
