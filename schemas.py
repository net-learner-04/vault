from pydantic import BaseModel, Field, field_validator, EmailStr, AfterValidator, ConfigDict, ValidationInfo
from typing import Annotated, Optional
from datetime import datetime


def validate_password(password):
    if len(password) < 10 or len(password.encode()) > 72:
        raise ValueError("Use at least 10 characters and at most 72 UTF-8 bytes.")
    return password


NewPassword = Annotated[str, AfterValidator(validate_password)]
Username = Annotated[str, Field(max_length=64, pattern=r"^[^/\\\x00-\x1f]+$")]


class Token(BaseModel):
    access_token: str
    token_type: str


class AccountRequestCreate(BaseModel):
    name: Username
    email: EmailStr
    passwd1: NewPassword
    passwd2: str
    message: Optional[str] = Field(None, max_length=2000)

    @field_validator('name', 'passwd1', 'passwd2')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Blank entries are not allowed.")
        return v

    @field_validator('passwd2')
    def passwd_check(cls, v, info: ValidationInfo):
        if 'passwd1' in info.data and v != info.data['passwd1']:
            raise ValueError("Password does not match.")
        return v


class AccountRequestResponse(BaseModel):
    id: int
    name: str
    email: str
    message: Optional[str] = None
    created_at: datetime
    status: str

    model_config = ConfigDict(from_attributes=True)


class UserUpdateName(BaseModel):
    new_name: Username
    password: str

    @field_validator('new_name', 'password')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Blank entries are not allowed.")
        return v


class UserUpdateEmail(BaseModel):
    new_email: EmailStr
    password: str

    @field_validator('password')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Blank entries are not allowed.")
        return v


class UserUpdatePassword(BaseModel):
    current_password: str
    new_password: NewPassword
    new_password2: str

    @field_validator('current_password', 'new_password', 'new_password2')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Blank entries are not allowed.")
        return v

    @field_validator('new_password2')
    def passwd_check(cls, v, info: ValidationInfo):
        if 'new_password' in info.data and v != info.data['new_password']:
            raise ValueError("Password does not match.")
        return v


class UserDelete(BaseModel):
    password: str

    @field_validator('password')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Blank entries are not allowed.")
        return v


class UserVerifyPassword(BaseModel):
    password: str


class PasswordResetConfirm(BaseModel):
    email: EmailStr
    code: str = Field(pattern=r'^[0-9]{6}$')
    new_password: NewPassword
    new_password2: str

    @field_validator('new_password', 'new_password2')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Blank entries are not allowed.")
        return v

    @field_validator('new_password2')
    def passwd_check(cls, v, info: ValidationInfo):
        if 'new_password' in info.data and v != info.data['new_password']:
            raise ValueError("Password does not match.")
        return v


class UserResponse(BaseModel):
    id: int
    name: str
    email: Optional[str] = None
    is_admin: bool
    failed_login: int
    locked_until: Optional[datetime] = None
    last_login: Optional[datetime] = None
    is_dormant: bool = False
    storage_limit: Optional[int] = None
    upload_limit: Optional[int] = None
    used_bytes: int = 0

    model_config = ConfigDict(from_attributes=True)


# ---- File schemas ----------------------------------------------------------

class FolderCreate(BaseModel):
    folder_name: str
    parent_id: Optional[int] = None

    @field_validator('folder_name')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Folder name cannot be empty.")
        return v


class FileRename(BaseModel):
    new_name: str

    @field_validator('new_name')
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Name cannot be empty.")
        return v


class FileMoveBody(BaseModel):
    file_id: int
    new_parent_id: Optional[int] = None


class FileCopyBody(BaseModel):
    file_id: int
    new_parent_id: Optional[int] = None


class ShareCreate(BaseModel):
    file_id: int
    expire_hours: int = Field(24, ge=1, le=8760)


class BatchDeleteBody(BaseModel):
    file_ids: list[int]


class BatchDownloadBody(BaseModel):
    file_ids: list[int] = Field(min_length=1)


class BatchMoveBody(BaseModel):
    file_ids: list[int]
    new_parent_id: Optional[int] = None


class FileOut(BaseModel):
    id: int
    file_name: str
    file_size: int
    file_type: Optional[str] = None
    is_folder: bool
    parent_id: Optional[int] = None
    create_date: datetime
    is_starred: bool
    is_deleted: bool
    deleted_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class SharedLinkOut(BaseModel):
    id: int
    token: str
    file_id: int
    owner_id: int
    expire_at: datetime
    create_date: datetime

    model_config = ConfigDict(from_attributes=True)
