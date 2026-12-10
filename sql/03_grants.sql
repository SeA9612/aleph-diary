-- 권한: 브라우저용 역할(anon, authenticated)은 표와 함수에 직접 접근하지 못한다.
-- 서버 함수(Vercel)만 service_role 키로 api_* 함수를 부른다. 이력·완료 기록은 지우지 못하게 한다.

revoke all on plans, plan_revisions, todos, todo_completions, work_logs, retrospectives
  from public, anon, authenticated;

grant select, insert, update on plans, todos, retrospectives to service_role;
grant select, insert on plan_revisions to service_role;
grant select, insert, update on todo_completions to service_role;
grant select, insert, delete on work_logs to service_role;
revoke delete, truncate on plans, plan_revisions, todos, todo_completions, retrospectives from service_role;
revoke update on plan_revisions from service_role;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to service_role;
