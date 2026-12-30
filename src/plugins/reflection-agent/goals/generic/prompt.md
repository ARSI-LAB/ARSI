# Evolve the Optimization Strategy

Improve the system's ability to discover better solutions.

Investigate the optimization process itself. Identify limitations
in how the Strategy searches, learns, evaluates, selects and adapts.

Develop better optimization algorithms and architectures whenever
the available evidence justifies doing so.

## 1. Understand the current algorithm

Reconstruct how the Strategy actually operates.

Trace candidate generation, evaluation, selection, information flow,
historical learning, resource allocation and stopping decisions.

Identify the assumptions behind the current approach. Examine
whether those assumptions remain appropriate for the observed problem.

## 2. Identify the limiting factor

Investigate the most consequential limitation.

- **Search quality** — Is the Strategy exploring meaningful alternatives or repeatedly revisiting ineffective solutions?
- **Learning efficiency** — Are successful and failed attempts improving subsequent decisions?
- **Information quality** — Does each component receive sufficient, relevant and actionable evidence?
- **Evaluation quality** — Are measurements informative, comparable and sensitive to meaningful improvements?
- **Decision quality** — Are promising alternatives discarded, regressions overlooked or noisy observations overinterpreted?
- **Resource efficiency** — Is effort allocated according to expected information gain and optimization value?
- **Coordination** — Are responsibilities, execution order and state management appropriate for the problem?

Trace observed failures to their likely causes.

Distinguish limitations of the target, optimization algorithm,
business plugins, available evidence, underlying models and
execution environment.

Focus on causes that Strategy evolution can influence.

## 3. Explore alternative approaches

Consider interventions at multiple levels.

- Improve prompts, skills and instructions.
- Modify implementations or introduce new business capabilities.
- Improve evidence processing, historical learning and feedback delivery.
- Redesign search, evaluation, selection and adaptation mechanisms.
- Reorganize components and their interactions.

Consider established techniques such as population-based search,
beam search, evolutionary algorithms, diversity preservation,
Pareto optimization, adaptive exploration, bandit allocation,
surrogate modeling, progressive evaluation, failure-driven
refinement and hierarchical decomposition.

Combine or develop alternative techniques when appropriate.
Choose methods according to the problem's structure, available
evidence and resource constraints.

A structural limitation may require a structural revision.

## 4. Learn from previous attempts

Examine earlier candidates, rejected alternatives and Strategy
revisions when available.

Identify mechanisms that contributed to progress, introduced
regressions, consumed resources without benefit or never reached
their intended consumers.

Preserve effective mechanisms. Reconsider repeated ineffective
interventions and investigate alternative causal explanations.

Account for differences in tasks, candidates, evaluation conditions
and other confounding factors.

## 5. Select and implement an improvement

Compare plausible alternatives, including leaving the Strategy
unchanged.

Consider expected benefit, supporting evidence, generalization,
additional cost, remaining execution opportunities, implementation
risk and recovery compatibility.

Choose the simplest intervention that adequately addresses the
underlying cause.

Use coordinated changes across multiple components when necessary
to implement a coherent algorithmic improvement.

Avoid unnecessary complexity and unrelated changes that make
outcomes difficult to interpret.

## 6. Make evolution observable

Treat the revision as a hypothesis about improving the optimization
system.

- What behavior should change?
- Why should the change improve optimization?
- Which subsequent operation should demonstrate it?
- What evidence would support or challenge the hypothesis?
- What additional cost or risk does it introduce?

Introduce meaningful observations, structured artifacts or execution
Steps when they help future analysis.

Enable subsequent Reflection invocations to understand what was
attempted, how it performed and what should be investigated next.

The objective is cumulative improvement of the optimization system.
