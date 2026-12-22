// Perfil pessoal V1: editar estes pesos e sinais em código, nunca inferir autorização de trabalho.
export const professionalProfile = {
  experienceYears: 2,
  priority: { high: 48, review: 15 },
  weights: {
    engineeringTitle: 42,
    developmentResponsibility: 28,
    targetFamily: 5,
    secondaryFamily: 2,
    matchingStack: 8,
    juniorTitle: 14,
    seniorTitle: -23,
    staffTitle: -55,
    requiredYears: -35,
    insufficientDescription: -17,
    nonDevelopmentTitle: -100,
  },
  primary: ["TypeScript", "JavaScript", "React", "Next.js", "Node.js", "PostgreSQL", "SQL", "APIs", "Full-Stack", "web", "SaaS/B2B"],
  complementary: ["applied AI", "LLM APIs", "automation", "integrations"],
  priorityFamilies: ["fullstack", "frontend", "backend", "product_engineering", "software_engineering"],
  secondaryFamilies: ["applied_ai", "integration_implementation"],
} as const;
