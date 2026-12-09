--
-- PostgreSQL database dump
--

\restrict Z3iVrgKeOy36H77wOiesD4sgcQzaZob7gcDj6k2LxWjYfPixQrK1AFeDZdiiTZn

-- Dumped from database version 18.6
-- Dumped by pg_dump version 18.6

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: alembic_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alembic_version (
    version_num character varying(32) NOT NULL
);


--
-- Name: component; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.component (
    row_id bigint NOT NULL,
    network_id bigint NOT NULL,
    component_type text NOT NULL,
    name text NOT NULL,
    added_in integer NOT NULL
);


--
-- Name: component_removal; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.component_removal (
    row_id bigint NOT NULL,
    removed_in integer NOT NULL,
    network_id bigint NOT NULL
);


--
-- Name: component_row_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.component ALTER COLUMN row_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.component_row_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: executor_heartbeats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.executor_heartbeats (
    executor_id text NOT NULL,
    beat_at double precision NOT NULL
);


--
-- Name: imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.imports (
    sequence bigint NOT NULL,
    import_id text NOT NULL,
    project text NOT NULL,
    network_name text NOT NULL,
    framework text NOT NULL,
    file_name text NOT NULL,
    staged_file text NOT NULL,
    title text,
    description text,
    status text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    workflow_id text,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    version_id text,
    failure_reason text,
    failure_detail text,
    load_failure_reason text,
    warnings text
);


--
-- Name: imports_sequence_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.imports ALTER COLUMN sequence ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.imports_sequence_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jobs (
    sequence bigint NOT NULL,
    job_id text NOT NULL,
    run_id text NOT NULL,
    status text NOT NULL,
    outcome_json text,
    created_at timestamp with time zone NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    workflow_id text,
    version_write_started_at timestamp with time zone
);


--
-- Name: jobs_sequence_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.jobs ALTER COLUMN sequence ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.jobs_sequence_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: keyframe; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.keyframe (
    keyframe_id bigint NOT NULL,
    network_id bigint NOT NULL,
    version_number integer NOT NULL
);


--
-- Name: keyframe_component; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.keyframe_component (
    keyframe_id bigint NOT NULL,
    row_id bigint NOT NULL,
    network_id bigint NOT NULL
);


--
-- Name: keyframe_keyframe_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.keyframe ALTER COLUMN keyframe_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.keyframe_keyframe_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: keyframe_value; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.keyframe_value (
    keyframe_id bigint NOT NULL,
    row_id bigint NOT NULL,
    network_id bigint NOT NULL
);


--
-- Name: network; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.network (
    network_id bigint NOT NULL,
    project_id bigint NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    current_version_number integer NOT NULL,
    last_version_number integer NOT NULL
);


--
-- Name: network_network_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.network ALTER COLUMN network_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.network_network_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: project; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project (
    project_id bigint NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL
);


--
-- Name: project_alias; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_alias (
    old_name text NOT NULL,
    renamed_at timestamp with time zone NOT NULL,
    new_name text NOT NULL
);


--
-- Name: project_project_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.project ALTER COLUMN project_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.project_project_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: run_log_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.run_log_lines (
    seq bigint NOT NULL,
    run_id text NOT NULL,
    job_id text NOT NULL,
    attempt integer NOT NULL,
    at timestamp with time zone NOT NULL,
    source text NOT NULL,
    text text NOT NULL,
    dropped integer
);


--
-- Name: run_log_lines_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.run_log_lines ALTER COLUMN seq ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.run_log_lines_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: run_log_restarts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.run_log_restarts (
    job_id text NOT NULL,
    attempt integer NOT NULL,
    restart integer NOT NULL
);


--
-- Name: runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.runs (
    sequence bigint NOT NULL,
    run_id text NOT NULL,
    network_project text,
    network_name text,
    network_version_id text,
    solve_params_json text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    finished_at timestamp with time zone,
    output_version_id text,
    objective text,
    solve_seconds double precision,
    idempotency_key text,
    input_kind text NOT NULL,
    input_framework text,
    input_topology_key text,
    input_series_key text,
    target_kind text NOT NULL,
    target_topology_key text,
    target_series_key text
);


--
-- Name: runs_sequence_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.runs ALTER COLUMN sequence ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.runs_sequence_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: staging_value; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staging_value (
    staging_key text NOT NULL,
    component_type text NOT NULL,
    component_name text NOT NULL,
    attribute text NOT NULL,
    "values" double precision[] NOT NULL,
    staged_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: value; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.value (
    row_id bigint NOT NULL,
    network_id bigint NOT NULL,
    component_type text NOT NULL,
    component_name text NOT NULL,
    attribute text NOT NULL,
    is_unmapped boolean NOT NULL,
    is_output boolean NOT NULL,
    value_kind text NOT NULL,
    number_value double precision,
    integer_value bigint,
    text_value text,
    boolean_value boolean,
    curve_x double precision[],
    "values" double precision[],
    length integer,
    added_in integer NOT NULL,
    CONSTRAINT ck_value_length CHECK ((NOT (length IS DISTINCT FROM
CASE value_kind
    WHEN 'series'::text THEN cardinality("values")
    ELSE NULL::integer
END))),
    CONSTRAINT ck_value_value_kind CHECK (
CASE value_kind
    WHEN 'scalar'::text THEN ((num_nonnulls(number_value, text_value, boolean_value) = 1) AND ((integer_value IS NULL) OR (number_value IS NOT NULL)) AND (num_nonnulls(curve_x, "values") = 0))
    WHEN 'constant'::text THEN ((number_value IS NOT NULL) AND (num_nonnulls(integer_value, text_value, boolean_value, curve_x, "values") = 0))
    WHEN 'curve'::text THEN ((num_nonnulls(curve_x, "values") = 2) AND (num_nonnulls(number_value, integer_value, text_value, boolean_value) = 0))
    WHEN 'series'::text THEN (("values" IS NOT NULL) AND (num_nonnulls(number_value, integer_value, text_value, boolean_value, curve_x) = 0))
    ELSE false
END)
);


--
-- Name: value_removal; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.value_removal (
    row_id bigint NOT NULL,
    removed_in integer NOT NULL,
    network_id bigint NOT NULL
);


--
-- Name: value_row_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.value ALTER COLUMN row_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.value_row_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.version (
    network_id bigint NOT NULL,
    version_number integer NOT NULL,
    parent_version_number integer,
    ancestors integer[] NOT NULL,
    title text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    last_accessed_at timestamp with time zone NOT NULL,
    authoring_run_id text,
    authoring_attempt_id text,
    restored_from text,
    copied_from_project text,
    copied_from_network text,
    copied_from_version_id text,
    authoring_import_id text,
    status text NOT NULL,
    framework_name text NOT NULL,
    network_description text NOT NULL,
    metadata jsonb NOT NULL,
    timesteps text[] NOT NULL,
    constraints jsonb NOT NULL,
    keyframe_id bigint NOT NULL,
    changes_since_keyframe integer NOT NULL,
    authoring_workflow_run_id text,
    authoring_step_key text,
    derived_values jsonb NOT NULL
);


--
-- Name: workflow_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_runs (
    run_id text NOT NULL,
    code_hash text NOT NULL,
    values_json text NOT NULL,
    steps_json text NOT NULL,
    solve_params_json text NOT NULL,
    status text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    note text,
    executor_id text,
    is_cancel_requested boolean DEFAULT false NOT NULL
);


--
-- Name: workflow_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_steps (
    sequence bigint NOT NULL,
    run_id text NOT NULL,
    step_key text NOT NULL,
    status text NOT NULL,
    started_at timestamp with time zone NOT NULL,
    finished_at timestamp with time zone,
    error_type text,
    error_message text,
    detail text
);


--
-- Name: workflow_steps_sequence_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.workflow_steps ALTER COLUMN sequence ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.workflow_steps_sequence_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Data for Name: alembic_version; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.alembic_version (version_num) FROM stdin;
0005
\.


--
-- Data for Name: component; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.component (row_id, network_id, component_type, name, added_in) FROM stdin;
1	1	Load	demand	1
2	1	Bus	north	1
3	1	Generator	gas	2
\.


--
-- Data for Name: component_removal; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.component_removal (row_id, removed_in, network_id) FROM stdin;
\.


--
-- Data for Name: executor_heartbeats; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.executor_heartbeats (executor_id, beat_at) FROM stdin;
\.


--
-- Data for Name: imports; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.imports (sequence, import_id, project, network_name, framework, file_name, staged_file, title, description, status, created_at, workflow_id, started_at, finished_at, version_id, failure_reason, failure_detail, load_failure_reason, warnings) FROM stdin;
\.


--
-- Data for Name: jobs; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.jobs (sequence, job_id, run_id, status, outcome_json, created_at, started_at, finished_at, workflow_id, version_write_started_at) FROM stdin;
\.


--
-- Data for Name: keyframe; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.keyframe (keyframe_id, network_id, version_number) FROM stdin;
1	1	1
\.


--
-- Data for Name: keyframe_component; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.keyframe_component (keyframe_id, row_id, network_id) FROM stdin;
1	1	1
1	2	1
\.


--
-- Data for Name: keyframe_value; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.keyframe_value (keyframe_id, row_id, network_id) FROM stdin;
1	1	1
1	2	1
\.


--
-- Data for Name: network; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.network (network_id, project_id, name, created_at, current_version_number, last_version_number) FROM stdin;
1	2	baseline	2026-11-06 06:54:20.160091+00	2	2
\.


--
-- Data for Name: project; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.project (project_id, name, description, created_at, updated_at) FROM stdin;
1			2026-11-06 06:54:20.10172+00	2026-11-06 06:54:20.10172+00
2	before-weightings		2026-11-06 06:54:20.155599+00	2026-11-06 06:54:20.155599+00
\.


--
-- Data for Name: project_alias; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.project_alias (old_name, renamed_at, new_name) FROM stdin;
\.


--
-- Data for Name: run_log_lines; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.run_log_lines (seq, run_id, job_id, attempt, at, source, text, dropped) FROM stdin;
\.


--
-- Data for Name: run_log_restarts; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.run_log_restarts (job_id, attempt, restart) FROM stdin;
\.


--
-- Data for Name: runs; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.runs (sequence, run_id, network_project, network_name, network_version_id, solve_params_json, created_at, finished_at, output_version_id, objective, solve_seconds, idempotency_key, input_kind, input_framework, input_topology_key, input_series_key, target_kind, target_topology_key, target_series_key) FROM stdin;
\.


--
-- Data for Name: staging_value; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.staging_value (staging_key, component_type, component_name, attribute, "values", staged_at) FROM stdin;
\.


--
-- Data for Name: value; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.value (row_id, network_id, component_type, component_name, attribute, is_unmapped, is_output, value_kind, number_value, integer_value, text_value, boolean_value, curve_x, "values", length, added_in) FROM stdin;
1	1	Load	demand	bus	f	f	scalar	\N	\N	north	\N	\N	\N	\N	1
2	1	Load	demand	p_set	f	f	series	\N	\N	\N	\N	\N	{10,20,30,40}	4	1
3	1	Generator	gas	bus	f	f	scalar	\N	\N	north	\N	\N	\N	\N	2
4	1	Generator	gas	marginal_cost	f	f	scalar	50	\N	\N	\N	\N	\N	\N	2
5	1	Generator	gas	p_nom	f	f	scalar	100	\N	\N	\N	\N	\N	\N	2
\.


--
-- Data for Name: value_removal; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.value_removal (row_id, removed_in, network_id) FROM stdin;
\.


--
-- Data for Name: version; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.version (network_id, version_number, parent_version_number, ancestors, title, description, created_at, last_accessed_at, authoring_run_id, authoring_attempt_id, restored_from, copied_from_project, copied_from_network, copied_from_version_id, authoring_import_id, status, framework_name, network_description, metadata, timesteps, constraints, keyframe_id, changes_since_keyframe, authoring_workflow_run_id, authoring_step_key, derived_values) FROM stdin;
1	1	\N	{1}	first		2026-11-06 06:54:20.160091+00	2026-11-06 06:54:20.160091+00	\N	\N	\N	\N	\N	\N	\N	not_run	pypsa		{}	{"2030-01-01 00:00","2030-01-01 01:00","2030-01-01 02:00","2030-01-01 03:00"}	[]	1	0	\N	\N	[]
1	2	1	{2,1}	second		2026-11-06 06:54:20.192322+00	2026-11-06 06:54:20.192322+00	\N	\N	\N	\N	\N	\N	\N	not_run	pypsa		{}	{"2030-01-01 00:00","2030-01-01 01:00","2030-01-01 02:00","2030-01-01 03:00"}	[]	1	4	\N	\N	[]
\.


--
-- Data for Name: workflow_runs; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.workflow_runs (run_id, code_hash, values_json, steps_json, solve_params_json, status, created_at, started_at, finished_at, note, executor_id, is_cancel_requested) FROM stdin;
\.


--
-- Data for Name: workflow_steps; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.workflow_steps (sequence, run_id, step_key, status, started_at, finished_at, error_type, error_message, detail) FROM stdin;
\.


--
-- Name: component_row_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.component_row_id_seq', 3, true);


--
-- Name: imports_sequence_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.imports_sequence_seq', 1, false);


--
-- Name: jobs_sequence_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.jobs_sequence_seq', 1, false);


--
-- Name: keyframe_keyframe_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.keyframe_keyframe_id_seq', 1, true);


--
-- Name: network_network_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.network_network_id_seq', 1, true);


--
-- Name: project_project_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.project_project_id_seq', 2, true);


--
-- Name: run_log_lines_seq_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.run_log_lines_seq_seq', 1, false);


--
-- Name: runs_sequence_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.runs_sequence_seq', 1, false);


--
-- Name: value_row_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.value_row_id_seq', 5, true);


--
-- Name: workflow_steps_sequence_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.workflow_steps_sequence_seq', 1, false);


--
-- Name: alembic_version alembic_version_pkc; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alembic_version
    ADD CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num);


--
-- Name: component pk_component; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.component
    ADD CONSTRAINT pk_component PRIMARY KEY (row_id);


--
-- Name: component_removal pk_component_removal; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.component_removal
    ADD CONSTRAINT pk_component_removal PRIMARY KEY (row_id, removed_in);


--
-- Name: executor_heartbeats pk_executor_heartbeats; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.executor_heartbeats
    ADD CONSTRAINT pk_executor_heartbeats PRIMARY KEY (executor_id);


--
-- Name: imports pk_imports; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.imports
    ADD CONSTRAINT pk_imports PRIMARY KEY (sequence);


--
-- Name: jobs pk_jobs; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT pk_jobs PRIMARY KEY (sequence);


--
-- Name: keyframe pk_keyframe; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe
    ADD CONSTRAINT pk_keyframe PRIMARY KEY (keyframe_id);


--
-- Name: keyframe_component pk_keyframe_component; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe_component
    ADD CONSTRAINT pk_keyframe_component PRIMARY KEY (keyframe_id, row_id);


--
-- Name: keyframe_value pk_keyframe_value; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe_value
    ADD CONSTRAINT pk_keyframe_value PRIMARY KEY (keyframe_id, row_id);


--
-- Name: network pk_network; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.network
    ADD CONSTRAINT pk_network PRIMARY KEY (network_id);


--
-- Name: project pk_project; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project
    ADD CONSTRAINT pk_project PRIMARY KEY (project_id);


--
-- Name: project_alias pk_project_alias; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_alias
    ADD CONSTRAINT pk_project_alias PRIMARY KEY (old_name, renamed_at);


--
-- Name: run_log_lines pk_run_log_lines; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.run_log_lines
    ADD CONSTRAINT pk_run_log_lines PRIMARY KEY (seq);


--
-- Name: run_log_restarts pk_run_log_restarts; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.run_log_restarts
    ADD CONSTRAINT pk_run_log_restarts PRIMARY KEY (job_id, attempt);


--
-- Name: runs pk_runs; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.runs
    ADD CONSTRAINT pk_runs PRIMARY KEY (sequence);


--
-- Name: staging_value pk_staging_value; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staging_value
    ADD CONSTRAINT pk_staging_value PRIMARY KEY (staging_key, component_type, component_name, attribute);


--
-- Name: value pk_value; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.value
    ADD CONSTRAINT pk_value PRIMARY KEY (row_id);


--
-- Name: value_removal pk_value_removal; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.value_removal
    ADD CONSTRAINT pk_value_removal PRIMARY KEY (row_id, removed_in);


--
-- Name: version pk_version; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version
    ADD CONSTRAINT pk_version PRIMARY KEY (network_id, version_number);


--
-- Name: workflow_runs pk_workflow_runs; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs
    ADD CONSTRAINT pk_workflow_runs PRIMARY KEY (run_id);


--
-- Name: workflow_steps pk_workflow_steps; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_steps
    ADD CONSTRAINT pk_workflow_steps PRIMARY KEY (sequence);


--
-- Name: component uq_component_row_id_network_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.component
    ADD CONSTRAINT uq_component_row_id_network_id UNIQUE (row_id, network_id);


--
-- Name: imports uq_imports_import_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.imports
    ADD CONSTRAINT uq_imports_import_id UNIQUE (import_id);


--
-- Name: jobs uq_jobs_job_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT uq_jobs_job_id UNIQUE (job_id);


--
-- Name: keyframe uq_keyframe_keyframe_id_network_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe
    ADD CONSTRAINT uq_keyframe_keyframe_id_network_id UNIQUE (keyframe_id, network_id);


--
-- Name: keyframe uq_keyframe_network_id_version_number; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe
    ADD CONSTRAINT uq_keyframe_network_id_version_number UNIQUE (network_id, version_number);


--
-- Name: network uq_network_project_id_name; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.network
    ADD CONSTRAINT uq_network_project_id_name UNIQUE (project_id, name);


--
-- Name: project uq_project_name; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project
    ADD CONSTRAINT uq_project_name UNIQUE (name);


--
-- Name: runs uq_runs_idempotency_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.runs
    ADD CONSTRAINT uq_runs_idempotency_key UNIQUE (idempotency_key);


--
-- Name: runs uq_runs_run_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.runs
    ADD CONSTRAINT uq_runs_run_id UNIQUE (run_id);


--
-- Name: value uq_value_row_id_network_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.value
    ADD CONSTRAINT uq_value_row_id_network_id UNIQUE (row_id, network_id);


--
-- Name: version uq_version_network_id_authoring_attempt_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version
    ADD CONSTRAINT uq_version_network_id_authoring_attempt_id UNIQUE (network_id, authoring_attempt_id);


--
-- Name: workflow_steps uq_workflow_steps_run_id_step_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_steps
    ADD CONSTRAINT uq_workflow_steps_run_id_step_key UNIQUE (run_id, step_key);


--
-- Name: ix_component_network_id_added_in; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_component_network_id_added_in ON public.component USING btree (network_id, added_in);


--
-- Name: ix_component_network_id_component_type_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_component_network_id_component_type_name ON public.component USING btree (network_id, component_type, name);


--
-- Name: ix_component_removal_network_id_removed_in; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_component_removal_network_id_removed_in ON public.component_removal USING btree (network_id, removed_in);


--
-- Name: ix_jobs_run_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_jobs_run_id ON public.jobs USING btree (run_id);


--
-- Name: ix_keyframe_component_row_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_keyframe_component_row_id ON public.keyframe_component USING btree (row_id);


--
-- Name: ix_keyframe_value_row_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_keyframe_value_row_id ON public.keyframe_value USING btree (row_id);


--
-- Name: ix_run_log_lines_job_id_attempt_seq; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_run_log_lines_job_id_attempt_seq ON public.run_log_lines USING btree (job_id, attempt, seq);


--
-- Name: ix_run_log_lines_run_id_seq; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_run_log_lines_run_id_seq ON public.run_log_lines USING btree (run_id, seq);


--
-- Name: ix_runs_network_project_network_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_runs_network_project_network_name ON public.runs USING btree (network_project, network_name);


--
-- Name: ix_value_attribute_number_value; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_value_attribute_number_value ON public.value USING btree (attribute, number_value);


--
-- Name: ix_value_attribute_text_value; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_value_attribute_text_value ON public.value USING btree (attribute, text_value);


--
-- Name: ix_value_network_id_added_in; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_value_network_id_added_in ON public.value USING btree (network_id, added_in);


--
-- Name: ix_value_network_id_component_type_component_name_attribute; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_value_network_id_component_type_component_name_attribute ON public.value USING btree (network_id, component_type, component_name, attribute);


--
-- Name: ix_value_removal_network_id_removed_in; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_value_removal_network_id_removed_in ON public.value_removal USING btree (network_id, removed_in);


--
-- Name: ix_version_ancestors; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_version_ancestors ON public.version USING gin (ancestors);


--
-- Name: component fk_component_network_id_added_in; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.component
    ADD CONSTRAINT fk_component_network_id_added_in FOREIGN KEY (network_id, added_in) REFERENCES public.version(network_id, version_number) ON DELETE CASCADE;


--
-- Name: component_removal fk_component_removal_network_id_removed_in; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.component_removal
    ADD CONSTRAINT fk_component_removal_network_id_removed_in FOREIGN KEY (network_id, removed_in) REFERENCES public.version(network_id, version_number) ON DELETE CASCADE;


--
-- Name: component_removal fk_component_removal_row_id_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.component_removal
    ADD CONSTRAINT fk_component_removal_row_id_network_id FOREIGN KEY (row_id, network_id) REFERENCES public.component(row_id, network_id) ON DELETE CASCADE;


--
-- Name: keyframe_component fk_keyframe_component_keyframe_id_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe_component
    ADD CONSTRAINT fk_keyframe_component_keyframe_id_network_id FOREIGN KEY (keyframe_id, network_id) REFERENCES public.keyframe(keyframe_id, network_id) ON DELETE CASCADE;


--
-- Name: keyframe_component fk_keyframe_component_row_id_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe_component
    ADD CONSTRAINT fk_keyframe_component_row_id_network_id FOREIGN KEY (row_id, network_id) REFERENCES public.component(row_id, network_id) ON DELETE CASCADE;


--
-- Name: keyframe fk_keyframe_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe
    ADD CONSTRAINT fk_keyframe_network_id FOREIGN KEY (network_id) REFERENCES public.network(network_id) ON DELETE CASCADE;


--
-- Name: keyframe fk_keyframe_network_id_version_number; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe
    ADD CONSTRAINT fk_keyframe_network_id_version_number FOREIGN KEY (network_id, version_number) REFERENCES public.version(network_id, version_number) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;


--
-- Name: keyframe_value fk_keyframe_value_keyframe_id_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe_value
    ADD CONSTRAINT fk_keyframe_value_keyframe_id_network_id FOREIGN KEY (keyframe_id, network_id) REFERENCES public.keyframe(keyframe_id, network_id) ON DELETE CASCADE;


--
-- Name: keyframe_value fk_keyframe_value_row_id_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.keyframe_value
    ADD CONSTRAINT fk_keyframe_value_row_id_network_id FOREIGN KEY (row_id, network_id) REFERENCES public.value(row_id, network_id) ON DELETE CASCADE;


--
-- Name: network fk_network_project_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.network
    ADD CONSTRAINT fk_network_project_id FOREIGN KEY (project_id) REFERENCES public.project(project_id);


--
-- Name: value fk_value_network_id_added_in; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.value
    ADD CONSTRAINT fk_value_network_id_added_in FOREIGN KEY (network_id, added_in) REFERENCES public.version(network_id, version_number) ON DELETE CASCADE;


--
-- Name: value_removal fk_value_removal_network_id_removed_in; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.value_removal
    ADD CONSTRAINT fk_value_removal_network_id_removed_in FOREIGN KEY (network_id, removed_in) REFERENCES public.version(network_id, version_number) ON DELETE CASCADE;


--
-- Name: value_removal fk_value_removal_row_id_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.value_removal
    ADD CONSTRAINT fk_value_removal_row_id_network_id FOREIGN KEY (row_id, network_id) REFERENCES public.value(row_id, network_id) ON DELETE CASCADE;


--
-- Name: version fk_version_authoring_run_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version
    ADD CONSTRAINT fk_version_authoring_run_id FOREIGN KEY (authoring_run_id) REFERENCES public.runs(run_id);


--
-- Name: version fk_version_keyframe_id_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version
    ADD CONSTRAINT fk_version_keyframe_id_network_id FOREIGN KEY (keyframe_id, network_id) REFERENCES public.keyframe(keyframe_id, network_id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: version fk_version_network_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version
    ADD CONSTRAINT fk_version_network_id FOREIGN KEY (network_id) REFERENCES public.network(network_id) ON DELETE CASCADE;


--
-- Name: version fk_version_network_id_parent_version_number; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version
    ADD CONSTRAINT fk_version_network_id_parent_version_number FOREIGN KEY (network_id, parent_version_number) REFERENCES public.version(network_id, version_number) ON DELETE RESTRICT;


--
-- PostgreSQL database dump complete
--

\unrestrict Z3iVrgKeOy36H77wOiesD4sgcQzaZob7gcDj6k2LxWjYfPixQrK1AFeDZdiiTZn
